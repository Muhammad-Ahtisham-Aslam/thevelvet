/* ============================================================
   THE VELVET — CORE SYSTEM ENGINE  (velvet-core.js)
   ------------------------------------------------------------
   Shared backend for all pages:
     • Session security gate (management-only portals)
     • Member authentication (NeonVaultDB users)
     • Auto-seed of member base on first run
     • TOTAL Import / Export of the ENTIRE app (all IndexedDB
       databases + all localStorage keys) in one JSON file
     • Application mirror vault (apply submissions kept safe)

   Include on every page BEFORE the page's own script:
     <script src="velvet-core.js"></script>
   ============================================================ */
(function (global) {
  'use strict';

  var CORE_VERSION = 3;
  var SESSION_KEY = 'velvet_session_v3';
  var SESSION_TTL_MS = 12 * 60 * 60 * 1000; /* 12 hours */

  var VAULT_DB = 'VelvetSystemDB';
  var VAULT_STORES = [
    { name: 'applications', keyPath: 'mirrorId', autoIncrement: true },
    { name: 'meta', keyPath: 'key' }
  ];

  /* Roles that unlock the management portals (mirrors the
     isManagement() logic of the NEON VAULT console exactly). */
  var MANAGEMENT_ROLES = [
    'Super Admin Ahtisham',
    'Super Admin Queen',
    'Assistant Queen',
    'Elite Member',
    'Elite & Recruiter',
    'Official Representative of Temporary Girls'
  ];

  /* Every database + store of the whole Velvet system. */
  var NEON_STORES = ['users', 'approvals', 'elections', 'complaints', 'notices',
    'notifications', 'mgmtMessages', 'memberMessages']
    .map(function (n) { return { name: n, keyPath: 'id', autoIncrement: true }; });

  var BACKUP_DB_CONFIGS = [
    { name: 'NeonVaultDB',          stores: NEON_STORES },
    { name: 'VelvetClubDB',         stores: [{ name: 'members', keyPath: 'id', autoIncrement: true,
                                      indexes: [{ name: 'currentId', keyPath: 'currentId', unique: true }] }] },
    { name: 'VelvetRosterTrackerDB', stores: [{ name: 'state' }, { name: 'photos' }] },
    { name: 'VelvetClubPhotoDB',    stores: [{ name: 'portraits' }, { name: 'archive' }] },
    { name: 'VelvetPortalDB',       stores: [{ name: 'candidates', keyPath: 'id' },
                                      { name: 'adminProfiles', keyPath: 'id' },
                                      { name: 'settings', keyPath: 'key' }] },
    { name: VAULT_DB,               stores: VAULT_STORES }
  ];

  /* localStorage keys that must NOT be exported (live sync noise) */
  var LS_SKIP = { velvet_sync_ping: 1 };

  /* ============================================================
     TINY HELPERS
     ============================================================ */
  function el(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, function (s) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s];
    });
  }

  function toast(msg, kind) {
    var t = el('vsToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'vsToast';
      t.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:99999;' +
        'padding:11px 22px;border-radius:14px;font:600 13px/1.4 Inter,system-ui,sans-serif;' +
        'box-shadow:0 10px 30px rgba(0,0,0,.5);opacity:0;transition:opacity .25s;pointer-events:none;' +
        'backdrop-filter:blur(8px);max-width:90vw;text-align:center';
      document.body.appendChild(t);
    }
    var palette = {
      success: 'background:rgba(6,40,26,.94);color:#6ee7b7;border:1px solid rgba(52,211,153,.5)',
      error: 'background:rgba(48,8,16,.94);color:#fda4af;border:1px solid rgba(244,63,94,.5)',
      info: 'background:rgba(12,10,28,.94);color:#fde68a;border:1px solid rgba(212,175,55,.5)'
    };
    t.style.cssText += ';' + (palette[kind] || palette.info);
    t.textContent = msg;
    requestAnimationFrame(function () { t.style.opacity = '1'; });
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.style.opacity = '0'; }, 2600);
  }

  /* ============================================================
     GENERIC INDEXEDDB LAYER
     ============================================================ */
  function openDBSimple(name) {
    return new Promise(function (res, rej) {
      var req = indexedDB.open(name);
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
      req.onblocked = function () { rej(new Error('Database "' + name + '" is busy. Close other Velvet tabs and retry.')); };
    });
  }

  /* Open a DB, creating any missing stores/indexes (bumps version). */
  function openDBEnsure(name, storeConfigs) {
    return openDBSimple(name).then(function (db) {
      var missing = (storeConfigs || []).filter(function (c) {
        return !db.objectStoreNames.contains(c.name);
      });
      if (!missing.length) return db;
      var next = db.version + 1;
      db.close();
      return new Promise(function (res, rej) {
        var req = indexedDB.open(name, next);
        req.onupgradeneeded = function (e) {
          var d = e.target.result;
          (storeConfigs || []).forEach(function (c) {
            if (d.objectStoreNames.contains(c.name)) return;
            var opts = (c.keyPath != null)
              ? { keyPath: c.keyPath, autoIncrement: !!c.autoIncrement }
              : {};
            var st = d.createObjectStore(c.name, opts);
            (c.indexes || []).forEach(function (ix) {
              try { st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique }); } catch (_) {}
            });
          });
        };
        req.onsuccess = function () { res(req.result); };
        req.onerror = function () { rej(req.error); };
        req.onblocked = function () { rej(new Error('Database "' + name + '" is busy. Close other Velvet tabs and retry.')); };
      });
    });
  }

  function txAll(db, store, mode, fn) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(store, mode);
      var req = fn(tx.objectStore(store));
      var out;
      req.onsuccess = function () { out = req.result; };
      tx.oncomplete = function () { res(out); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error || new Error('Transaction aborted')); };
    });
  }

  function storeGetAll(db, store) { return txAll(db, store, 'readonly', function (st) { return st.getAll(); }); }
  function storeGetAllKeys(db, store) { return txAll(db, store, 'readonly', function (st) { return st.getAllKeys(); }); }
  function storePut(db, store, value, key) {
    return txAll(db, store, 'readwrite', function (st) {
      return (key !== undefined && key !== null) ? st.put(value, key) : st.put(value);
    });
  }
  function storeClear(db, store) { return txAll(db, store, 'readwrite', function (st) { return st.clear(); }); }

  function readStoreFull(db, storeName) {
    return new Promise(function (res) {
      if (!db.objectStoreNames.contains(storeName)) return res(null);
      var tx = db.transaction(storeName, 'readonly');
      var st = tx.objectStore(storeName);
      var values = [], keys = [];
      var r1 = st.getAll(), r2 = st.getAllKeys();
      r1.onsuccess = function () { values = r1.result || []; };
      r2.onsuccess = function () { keys = r2.result || []; };
      var indexes = [];
      for (var i = 0; i < st.indexNames.length; i++) {
        var ix = st.index(st.indexNames[i]);
        indexes.push({ name: ix.name, keyPath: ix.keyPath, unique: ix.unique });
      }
      tx.oncomplete = function () {
        var records = values.map(function (v, idx) {
          /* out-of-line key (no keyPath stores) must travel with its key */
          var k = (st.keyPath == null && keys[idx] !== undefined) ? keys[idx] : null;
          return { k: k, v: v };
        });
        res({
          name: storeName,
          keyPath: st.keyPath === null ? null : st.keyPath,
          autoIncrement: !!st.autoIncrement,
          indexes: indexes,
          records: records
        });
      };
      tx.onerror = function () { res({ name: storeName, keyPath: st.keyPath, autoIncrement: !!st.autoIncrement, indexes: indexes, records: [] }); };
    });
  }

  /* ============================================================
     MEMBER BASE (NeonVaultDB) — AUTH + SEED
     ============================================================ */
  function defaultAvatar(name) {
    return 'https://api.dicebear.com/7.x/bottts/svg?seed=' + encodeURIComponent(name || 'user');
  }

  function seedUsers() {
    var starterGirlAvatar = defaultAvatar('Nidhi Malik');
    return [
      { memberId: 'V-1', name: 'Ahtisham', username: 'ahtisham', email: 'ahtisham@velvat.com', password: '123', role: 'Super Admin Ahtisham', memberType: 'Permanent Member', status: 'Active', rating: 5.0, monthlySalary: 1000000, walletBalance: 1000000, avatarUrl: defaultAvatar('Ahtisham'), instaUrl: 'https://instagram.com/ahtisham', hasLoggedIn: true },
      { memberId: 'V-2', name: 'Jaat Nia', username: 'jaatnia', email: 'jaatnia@velvat.com', password: '123', role: 'Super Admin Queen', memberType: 'Permanent Member', status: 'Active', rating: 5.0, monthlySalary: 700000, walletBalance: 700000, avatarUrl: starterGirlAvatar, instaUrl: 'https://instagram.com/jaatnia', hasLoggedIn: true },
      { memberId: 'V-3', name: 'Prachi', username: 'prachi', email: 'prachi@velvat.com', password: '123', role: 'Assistant Queen', memberType: 'Permanent Member', status: 'Active', rating: 4.8, monthlySalary: 500000, walletBalance: 500000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-4', name: 'Preeti', username: 'preeti', email: 'preeti@velvat.com', password: '123', role: 'Assistant Queen', memberType: 'Permanent Member', status: 'Active', rating: 4.7, monthlySalary: 500000, walletBalance: 500000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-5', name: 'Nidhi Malik', username: 'nidhi', email: 'nidhi@velvat.com', password: '123', role: 'Elite & Recruiter', memberType: 'Permanent Member', status: 'Active', rating: 4.5, monthlySalary: 450000, walletBalance: 450000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-6', name: 'Vidhi', username: 'vidhi', email: 'vidhi@velvat.com', password: '123', role: 'Elite Member', memberType: 'Permanent Member', status: 'Active', rating: 4.5, monthlySalary: 450000, walletBalance: 450000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true }
    ];
  }

  /* Creates NeonVaultDB (if needed) and seeds default users the
     first time only — mirrors the console's own runSeed(). */
  var ensureBasePromise = null;
  function ensureMemberBase() {
    /* singleton: concurrent calls (login-during-boot) ek hi chain share karein —
       dobara version-bump race na ho */
    if (ensureBasePromise) return ensureBasePromise;
    ensureBasePromise = openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
      return storeGetAll(db, 'users').then(function (users) {
        if (users.length) { db.close(); return false; }
        return new Promise(function (res, rej) {
          var tx = db.transaction('users', 'readwrite');
          var st = tx.objectStore('users');
          seedUsers().forEach(function (u) { st.add(u); });
          tx.oncomplete = function () { res(true); };
          tx.onerror = function () { rej(tx.error); };
        });
      }).then(function (seeded) { db.close(); return seeded; });
    }).catch(function (err) { ensureBasePromise = null; throw err; });
    return ensureBasePromise;
  }

  function memberLogin(identifier, password) {
    return ensureMemberBase().then(function () {
      return openDBSimple('NeonVaultDB').then(function (db) {
        return storeGetAll(db, 'users').then(function (users) {
          db.close();
          var id = String(identifier || '').trim().toLowerCase();
          var found = null;
          for (var i = 0; i < users.length; i++) {
            var u = users[i];
            if ((String(u.username || '').toLowerCase() === id || String(u.email || '').toLowerCase() === id) &&
                String(u.password || '') === String(password || '')) { found = u; break; }
          }
          if (!found) throw new Error('Invalid credentials');
          return found;
        });
      });
    });
  }

  /* ============================================================
     SESSION SECURITY GATE
     ============================================================ */
  function isManagementUser(u) {
    if (!u) return false;
    if (MANAGEMENT_ROLES.indexOf(String(u.role || '')) !== -1) return true;
    /* mirror console's isAhtisham() */
    return String(u.name || '').toLowerCase() === 'ahtisham';
  }

  function readSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token || !s.exp || Date.now() > s.exp) return null;
      return s;
    } catch (_) { return null; }
  }

  function createSession(user) {
    var s = {
      token: 'vtx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      userId: (user && user.id != null) ? user.id : null,
      username: (user && (user.username || user.email)) || '',
      name: (user && user.name) || '',
      role: (user && user.role) || '',
      memberId: (user && user.memberId) || '',
      avatarUrl: (user && user.avatarUrl) || '',
      rating: (user && user.rating) != null ? user.rating : '',
      walletBalance: (user && user.walletBalance) != null ? user.walletBalance : '',
      isManagement: isManagementUser(user),
      issuedAt: Date.now(),
      exp: Date.now() + SESSION_TTL_MS
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (_) {}
    return s;
  }

  function destroySession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  /* Page guard — call at top of protected pages.
     Returns true when a MANAGEMENT session exists, otherwise
     redirects to the gateway and returns false. */
  function requireManagement(pageTag) {
    var s = readSession();
    if (s && s.isManagement) return true;
    try {
      location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal'));
    } catch (_) {}
    return false;
  }

  /* Page guard (member-level) — any valid Velvet session:
     management AND ordinary members (Temporary / Permanent).
     No session at all → redirect to gateway. */
  function requireMember(pageTag) {
    var s = readSession();
    if (s) return true;
    try {
      location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal'));
    } catch (_) {}
    return false;
  }

  /* ============================================================
     APPLICATION MIRROR VAULT (apply submissions kept safe)
     ============================================================ */
  function mirrorApplication(candidateRecord) {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storePut(db, 'applications', {
        record: candidateRecord,
        mirroredAt: new Date().toISOString()
      }).then(function () { db.close(); });
    }).catch(function () { /* mirror must never block the form */ });
  }

  function readMirroredApplications() {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storeGetAll(db, 'applications').then(function (rows) { db.close(); return rows; });
    });
  }

  function readLogo() {
    return openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
      return new Promise(function (res) {
        if (!db.objectStoreNames.contains('settings')) return res('');
        var tx = db.transaction('settings', 'readonly');
        var rq = tx.objectStore('settings').get('logo');
        rq.onsuccess = function () { res(rq.result ? (rq.result.val || '') : ''); };
        rq.onerror = function () { res(''); };
        tx.oncomplete = function () {};
      }).then(function (logo) { db.close(); return logo; });
    }).catch(function () { return ''; });
  }

  /* ============================================================
     TOTAL EXPORT — the ENTIRE system in one JSON file
     ============================================================ */
  function collectTotalBackup() {
    var payload = {
      app: 'THE VELVET — TOTAL SYSTEM BACKUP',
      coreVersion: CORE_VERSION,
      exportedAt: new Date().toISOString(),
      databases: [],
      localStorage: {}
    };
    var chain = Promise.resolve();
    BACKUP_DB_CONFIGS.forEach(function (spec) {
      chain = chain.then(function () {
        return openDBEnsure(spec.name, spec.stores).then(function (db) {
          var storeNames = [];
          for (var i = 0; i < db.objectStoreNames.length; i++) storeNames.push(db.objectStoreNames[i]);
          return Promise.all(storeNames.map(function (sn) { return readStoreFull(db, sn); }))
            .then(function (stores) {
              payload.databases.push({ name: spec.name, version: db.version, stores: stores });
              db.close();
            });
        }).catch(function (err) {
          payload.databases.push({ name: spec.name, version: null, stores: [], error: String(err && err.message || err) });
        });
      });
    });
    chain = chain.then(function () {
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (LS_SKIP[k]) continue;
          payload.localStorage[k] = localStorage.getItem(k);
        }
      } catch (_) {}
      return payload;
    });
    return chain;
  }

  function stampName(prefix, ext) {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return prefix + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '.' + (ext || 'json');
  }

  function downloadJSON(obj, filename) {
    var json = JSON.stringify(obj, null, 2);
    var blob = new Blob([json], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
  }

  function exportAll() {
    return collectTotalBackup().then(function (payload) {
      var nDbs = payload.databases.length;
      var nRecs = payload.databases.reduce(function (acc, d) {
        return acc + (d.stores || []).reduce(function (a, s) { return a + (s.records || []).length; }, 0);
      }, 0);
      downloadJSON(payload, stampName('velvet-total-backup-', 'json'));
      toast('Total backup downloaded — ' + nDbs + ' databases, ' + nRecs + ' records', 'success');
      return { databases: nDbs, records: nRecs };
    });
  }

  /* ============================================================
     TOTAL IMPORT — restore everything from a backup file
     ============================================================ */
  function restoreTotalBackup(payload) {
    var chain = Promise.resolve();
    (payload.databases || []).forEach(function (dbSpec) {
      if (!dbSpec || !dbSpec.name || !Array.isArray(dbSpec.stores)) return;
      var cfg = dbSpec.stores
        .filter(function (s) { return s && s.name; })
        .map(function (s) {
          var c = { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
          if (c.keyPath === null) c.keyPath = null;
          return c;
        });
      chain = chain.then(function () {
        return openDBEnsure(dbSpec.name, cfg).then(function (db) {
          var inner = Promise.resolve();
          dbSpec.stores.forEach(function (s) {
            if (!db.objectStoreNames.contains(s.name)) return;
            inner = inner.then(function () {
              return storeClear(db, s.name).then(function () {
                var putChain = Promise.resolve();
                (s.records || []).forEach(function (r) {
                  putChain = putChain.then(function () {
                    try {
                      if (s.keyPath == null) return storePut(db, s.name, r.v, r.k);
                      return storePut(db, s.name, r.v);
                    } catch (_) { return Promise.resolve(); }
                  });
                });
                return putChain;
              });
            });
          });
          return inner.then(function () { db.close(); });
        }).catch(function (err) {
          console.error('[VS] import failed for ' + dbSpec.name, err);
        });
      });
    });
    chain = chain.then(function () {
      try {
        var ls = payload.localStorage || {};
        Object.keys(ls).forEach(function (k) {
          if (LS_SKIP[k]) return;
          try { localStorage.setItem(k, ls[k]); } catch (_) {}
        });
      } catch (_) {}
    });
    return chain;
  }

  function backupSummary(payload) {
    var total = 0, perDb = [];
    (payload.databases || []).forEach(function (d) {
      var n = (d.stores || []).reduce(function (a, s) { return a + (s.records || []).length; }, 0);
      total += n;
      perDb.push(d.name + ': ' + n);
    });
    var lsKeys = Object.keys(payload.localStorage || {}).length;
    return { total: total, perDb: perDb.join('  •  '), lsKeys: lsKeys, exportedAt: payload.exportedAt };
  }

  function importAllFromFile(file) {
    return new Promise(function (res, rej) {
      var reader = new FileReader();
      reader.onerror = function () { rej(new Error('Could not read the selected file.')); };
      reader.onload = function (evt) {
        var payload;
        try { payload = JSON.parse(evt.target.result); }
        catch (e) { rej(new Error('Not a valid JSON backup file.')); return; }
        if (!payload || payload.app !== 'THE VELVET — TOTAL SYSTEM BACKUP' || !Array.isArray(payload.databases)) {
          rej(new Error('This file is not a Velvet TOTAL backup. Use the file created by "Export Total Backup".')); return;
        }
        res(payload);
      };
      reader.readAsText(file);
    });
  }

  /* ============================================================
     PUBLIC API  —  global window.VS
     ============================================================ */
  var VS = {
    version: CORE_VERSION,
    MANAGEMENT_ROLES: MANAGEMENT_ROLES,
    escapeHtml: escapeHtml,
    toast: toast,
    el: el,
    defaultAvatar: defaultAvatar,

    session: {
      read: readSession,
      create: createSession,
      destroy: destroySession,
      isManagementUser: isManagementUser
    },

    auth: {
      login: memberLogin,
      ensureBase: ensureMemberBase
    },

    guard: {
      requireManagement: requireManagement,
      requireMember: requireMember
    },

    vault: {
      mirrorApplication: mirrorApplication,
      readApplications: readMirroredApplications,
      readLogo: readLogo,
      openEnsure: openDBEnsure,
      getAll: storeGetAll
    },

    backup: {
      exportAll: exportAll,
      collect: collectTotalBackup,
      importFromFile: importAllFromFile,
      restore: restoreTotalBackup,
      summary: backupSummary,
      databases: BACKUP_DB_CONFIGS
    }
  };

  /* ============================================================
     ☁️ CLOUD SYNC ENGINE — har device pe same data, no import/export
     ------------------------------------------------------------
     • Data IndexedDB mein hi rehta hai (offline-first), aur
       har write automatically cloud pe push hota hai (debounced).
     • Har 2.5 second poll: doosre device/tab ke changes auto-aate
       hain (same tab + sab tabs live update).
     • Cloud = jsonblob.com free storage — NO ACCOUNT NEEDED.
       Ek dafa Master Control se "Cloud Setup" karo → 2 blobs
       bante hain (data + media) → config line velvet-cloud-config.js
       mein paste → GitHub pe push → bas, har device sync!
     • Cloud na ho to system bilkul pehle jaisa chalta hai
       (local IndexedDB) — kuch bhi nahi tootta.
     ============================================================ */
  var CLOUD_DATA_DBS = ['NeonVaultDB', 'VelvetClubDB', 'VelvetPortalDB', 'VelvetSystemDB'];
  var CLOUD_MEDIA_DBS = ['VelvetRosterTrackerDB', 'VelvetClubPhotoDB'];

  function cloudBase() {
    try {
      var qp = new URLSearchParams(location.search).get('cloudBase');
      if (qp) return qp;
      if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.base) return window.VELVET_CLOUD_OVERRIDE.base;
    } catch (_) {}
    var c = window.VELVET_CLOUD_CONFIG || {};
    return c.base || 'https://jsonblob.com/api/jsonBlob/';
  }

  function cloudIds() {
    /* PRECEDENCE (fix): test-override > FILE config > purana LS-override.
       File config jeet-ta hai taake PC ka purana "Create Cloud" override
       devices ko alag-alag jagah na bheje — SAB devices ek hi cloud pe. */
    var fileCfg = window.VELVET_CLOUD_CONFIG || {};
    if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.data) {
      return { data: window.VELVET_CLOUD_OVERRIDE.data || '', media: window.VELVET_CLOUD_OVERRIDE.media || '', base: window.VELVET_CLOUD_OVERRIDE.base || '' };
    }
    if (fileCfg.data) {
      /* stale override saaf kar do (purani Create wali JS-blob IDs) */
      try { localStorage.removeItem('velvet_cloud_config_override'); } catch (_) {}
      return { data: fileCfg.data || '', media: fileCfg.media || '', base: fileCfg.base || '' };
    }
    var ov = null;
    try { ov = JSON.parse(localStorage.getItem('velvet_cloud_config_override') || 'null'); } catch (_) {}
    if (ov && ov.data) return { data: ov.data || '', media: ov.media || '', base: ov.base || '' };
    return { data: '', media: '', base: '' };
  }

  /* provider-aware URL: kvdb.io buckets store under a key, jsonblob under the id itself */
  function cloudUrlFor(kind) {
    var ids = cloudIds();
    var id = ids[kind];
    if (!id) return '';
    if (cloudSb()) return id; /* Supabase mode: "url" = key prefix ('data' / 'media') */
    var base = cloudBase();
    if (/kvdb\.io/i.test(base)) return base + id + '/v1';
    return base + id;
  }

  /* textdb.dev: POST-based writes, ~1MB limit → chunked storage.
     Base-shape detection: /api/data/ waale providers textdb-style hote hain. */
  function cloudIsTextdb() {
    if (cloudSb()) return true; /* Supabase bhi same chunked key-value format use karta hai */
    var b = cloudBase();
    return /textdb\.dev/i.test(b) || /\/api\/data\/$/.test(b);
  }

  /* ================= SUPABASE TRANSPORT =================
     velvet-cloud-config.js mein supabaseUrl + supabaseKey ho to saara cloud data
     Supabase table (default: velvet_kv, columns key/value) mein jata hai.
     Engine (merge, tombstones, pics, IndexedDB) bilkul wahi hai — sirf
     transport badla hai. Setup SQL: supabase-setup.sql */
  function cloudSb() {
    try {
      if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.data) return null;
      var c = window.VELVET_CLOUD_CONFIG || {};
      if (!c.supabaseUrl || !c.supabaseKey) return null;
      return { url: String(c.supabaseUrl).replace(/\/+$/, ''), key: c.supabaseKey, table: c.supabaseTable || 'velvet_kv' };
    } catch (_) { return null; }
  }
  function cloudSbHeaders(extra) {
    var sb = cloudSb();
    var h = { 'apikey': sb.key };
    for (var k in (extra || {})) h[k] = extra[k];
    return h;
  }
  /* key-value READ: text wapas deta hai; na milne par Error(status 404) */
  function cloudKvGet(prefix, suffix) {
    var sb = cloudSb();
    var key = prefix + suffix;
    if (sb) {
      return fetch(sb.url + '/rest/v1/' + sb.table + '?select=value&key=eq.' + encodeURIComponent(key) + '&limit=1',
        { method: 'GET', cache: 'no-store', headers: cloudSbHeaders({ 'Accept': 'application/json' }) }).then(function (res) {
        /* 404 yahan = TABLE nahi mili (supabase-setup.sql nahi chali) — "key khaali" NAHI.
           Isay 502 bana do taake engine cloud ko khaali samajh ke kuch overwrite na kare. */
        if (!res.ok) { var e = new Error('HTTP ' + res.status + ' (Supabase table/RLS check karo)'); e.status = (res.status === 404 ? 502 : res.status); throw e; }
        return res.json();
      }).then(function (rows) {
        if (!rows || !rows.length || typeof rows[0].value !== 'string') { var e2 = new Error('HTTP 404'); e2.status = 404; throw e2; }
        return rows[0].value;
      });
    }
    return fetch(prefix + suffix, { method: 'GET', cache: 'no-store' }).then(function (r) {
      if (!r.ok) { var e3 = new Error('HTTP ' + r.status); e3.status = r.status; throw e3; }
      return r.text();
    });
  }
  /* meta jaisi JSON key: parse fail = null (purane cloudFetchJSON jaisa) */
  function cloudKvGetJSON(prefix, suffix) {
    return cloudKvGet(prefix, suffix).then(function (t) { try { return JSON.parse(t); } catch (_) { return null; } });
  }
  /* key-value WRITE (upsert) */
  function cloudKvSet(prefix, suffix, text, contentType) {
    var sb = cloudSb();
    var key = prefix + suffix;
    if (sb) {
      return fetch(sb.url + '/rest/v1/' + sb.table + '?on_conflict=key', {
        method: 'POST',
        headers: cloudSbHeaders({ 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify({ key: key, value: text, updated_at: new Date().toISOString() })
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) { var e = new Error('HTTP ' + res.status + ' ' + String(t || '').slice(0, 160)); e.status = res.status; throw e; });
        }
      });
    }
    return fetch(prefix + suffix, { method: 'POST', headers: { 'Content-Type': contentType || 'text/plain' }, body: text }).then(function (r) {
      if (!r.ok) { var e2 = new Error('HTTP ' + r.status); e2.status = r.status; throw e2; }
    });
  }
  /* chunks ko jod ke parse karo. Supabase mode mein adhoora/mixed read = SyntaxError
     NAHI (warna cloud "khaali" samjha jata aur push clobber karta) — retryable error. */
  function cloudParseChunks(text) {
    try { return JSON.parse(text); } catch (e) {
      if (cloudSb()) { var er = new Error('cloud chunks incomplete (write chal raha hai) — dobara try'); er.status = 503; throw er; }
      throw e;
    }
  }

  /* remote payload parhne ka helper (pull aur merge-push dono use karte hain) */
  /* remote payload parhne ka helper — GUARDED: failed=true = network/HTTP fail
     (push isi pe ABORT hota hai warna local-only merge pura cloud CLOBBER kar deta!) */
  function cloudReadRemoteGuarded(kind) {
    var url = cloudUrlFor(kind);
    if (!url) return Promise.resolve({ remote: null, failed: false });
    if (cloudIsTextdb()) {
      return cloudKvGetJSON(url, '__meta').then(function (meta) {
        if (!meta || typeof meta !== 'object' || !meta.chunks) return { remote: null, failed: false };
        if (meta.size > PIC_SKIP_SIZE) { console.warn('[CLOUD] payload bohat bara (' + meta.size + 'B) — push abort (clobber guard)'); return { remote: null, failed: true }; }
        var n = meta.chunks;
        var parts = new Array(n);
        var g = Promise.resolve();
        for (var i = 0; i < n; i++) {
          (function (i2) {
            g = g.then(function () {
              return cloudKvGet(url, '__c' + i2).then(function (t) { parts[i2] = t; });
            });
          })(i);
        }
        return g.then(function () { return { remote: cloudParseChunks(parts.join('')), failed: false }; });
      }).catch(function (err) {
        if (err instanceof SyntaxError) return { remote: null, failed: false }; /* khaali text = cloud khaali */
        if (err && err.status === 404) return { remote: null, failed: false };
        return { remote: null, failed: true };
      });
    }
    return cloudFetchJSON(url, { method: 'GET', cache: 'no-store' }).then(function (payload) {
      return { remote: payload, failed: false };
    }).catch(function (err) {
      if (err && err.status === 404) return { remote: null, failed: false };
      return { remote: null, failed: true };
    });
  }

  /* UNION merge: local + remote records. Same-key conflicts use the latest
     per-record sync timestamp; unstamped legacy conflicts prefer remote. */
  function cloudMergePayloads(local, remote) {
    if (!remote || typeof remote !== 'object' || !Array.isArray(remote.databases) || !remote.databases.length) return local;
    local.rev = Math.max(local.rev || 1, remote.rev || 0) + 1;
    local.updatedAt = new Date().toISOString();
    remote.databases.forEach(function (rdb) {
      var have = false;
      local.databases.forEach(function (d) { if (d.name === rdb.name) have = true; });
      if (!have) local.databases.push(rdb);
    });
    local.databases.forEach(function (ldb) {
      var rdb = null;
      remote.databases.forEach(function (d) { if (d.name === ldb.name) rdb = d; });
      if (!rdb || !Array.isArray(rdb.stores)) return;
      (ldb.stores || []).forEach(function (lst) {
        var rst = null;
        (rdb.stores || []).forEach(function (s2) { if (s2.name === lst.name) rst = s2; });
        if (!rst || !Array.isArray(rst.records) || !rst.records.length) return;
        var kp = (lst.keyPath === undefined ? null : lst.keyPath);
        function keyOf(rec) {
          if (kp != null && rec.v && rec.v[kp] !== undefined) return 'k:' + String(rec.v[kp]);
          if (rec.k !== undefined && rec.k !== null) return 'o:' + String(rec.k);
          return null;
        }
        var byKey = {};
        lst.records.forEach(function (r, idx) { var k = keyOf(r); if (k) byKey[k] = idx; });
        rst.records.forEach(function (rr) {
          var k = keyOf(rr);
          if (!k) return;
          if (byKey[k] === undefined) {
            byKey[k] = lst.records.length;
            lst.records.push(rr);
            return;
          }
          var idx = byKey[k];
          var localRecord = lst.records[idx];
          var localStamp = Number(localRecord && localRecord.v && localRecord.v._velvetSyncUpdatedAt) || 0;
          var remoteStamp = Number(rr && rr.v && rr.v._velvetSyncUpdatedAt) || 0;
          if (remoteStamp >= localStamp) lst.records[idx] = rr;
        });
      });
    });
    if (remote.localStorage && typeof remote.localStorage === 'object') {
      var merged = {};
      var k;
      for (k in remote.localStorage) merged[k] = remote.localStorage[k];
      for (k in (local.localStorage || {})) merged[k] = local.localStorage[k];
      local.localStorage = merged;
    }
    local.tombstones = cloudMergeTombstones(local.tombstones, remote.tombstones);
    return local;
  }

  /* ================= TOMBSTONES (delete-sync) =================
     Push ke waqt: lastKeys vs current snapshot → jo keys gayab = DELETED.
     Cloud pe tombstone jata hai → har device pe apply ke baad wo records
     DELETE ho jate hain. Re-add ho jaye to tombstone khud clear ho jata hai. */
  function cloudDbKeys(dbSpec) {
    var out = {};
    (dbSpec.stores || []).forEach(function (st) {
      var kp = (st.keyPath === undefined ? null : st.keyPath);
      var arr = [];
      (st.records || []).forEach(function (r) {
        if (kp != null && r.v && r.v[kp] !== undefined) arr.push('k:' + String(r.v[kp]));
        else if (r.k !== undefined && r.k !== null) arr.push('o:' + String(r.k));
      });
      out[st.name] = arr;
    });
    return out;
  }
  function cloudLoadKeysCache() {
    try { return JSON.parse(localStorage.getItem('velvet_cloud_keys') || '{}') || {}; } catch (_) { return {}; }
  }
  function cloudSaveKeysCache(kc) {
    try { localStorage.setItem('velvet_cloud_keys', JSON.stringify(kc)); } catch (_) {}
  }
  function cloudDeletedTombstones(kind, snapshots) {
    var kc = cloudLoadKeysCache();
    var last = kc[kind] || {};
    var cur = {};
    (snapshots || []).forEach(function (db) { cur[db.name] = cloudDbKeys(db); });
    var out = {};
    for (var dbName in cur) {
      var stores = cur[dbName];
      for (var sn in stores) {
        var lastArr = (last[dbName] && last[dbName][sn]) || [];
        if (!lastArr.length) continue;
        var curSet = {};
        stores[sn].forEach(function (k) { curSet[k] = 1; });
        var del = lastArr.filter(function (k) { return !curSet[k]; });
        if (del.length) { out[dbName] = out[dbName] || {}; out[dbName][sn] = del; }
      }
    }
    return out;
  }
  function cloudSeenTombstones(kind) {
    var tseen = {};
    try { tseen = JSON.parse(localStorage.getItem('velvet_cloud_tseen') || '{}') || {}; } catch (_) {}
    return tseen[kind] || {};
  }
  function cloudMarkSeenTombstones(kind, tombstones) {
    if (!tombstones || typeof tombstones !== 'object') return;
    try {
      var tseen = JSON.parse(localStorage.getItem('velvet_cloud_tseen') || '{}') || {};
      tseen[kind] = cloudMergeTombstones(tseen[kind], tombstones);
      localStorage.setItem('velvet_cloud_tseen', JSON.stringify(tseen));
    } catch (_) {}
  }
  function cloudPruneTombstones(ts, curKeys, seenKeys) {
    var out = {};
    for (var dbName in (ts || {})) {
      var stores = ts[dbName];
      for (var sn in stores) {
        var curArr = (curKeys[dbName] && curKeys[dbName][sn]) || [];
        var curSet = {};
        curArr.forEach(function (k) { curSet[k] = 1; });
        var seenArr = (seenKeys[dbName] && seenKeys[dbName][sn]) || [];
        var seenSet = {};
        seenArr.forEach(function (k) { seenSet[k] = 1; });
        /* sirf wo tombstone prune ho jo device ne PULL se dekhi thi aur record
           wapas add ho gaya ho. Jo tombstone device ne kabhi dekhi nahi (uska
           record purana/stale hai) wo ZINDA rahegi — warna delete udd jati */
        var kept = stores[sn].filter(function (k) { return !(curSet[k] && seenSet[k]); });
        if (kept.length) { out[dbName] = out[dbName] || {}; out[dbName][sn] = kept; }
      }
    }
    return out;
  }
  function cloudMergeTombstones(a, b) {
    var out = {};
    function absorb(ts) {
      for (var dbName in (ts || {})) {
        var stores = ts[dbName];
        for (var sn in stores) {
          out[dbName] = out[dbName] || {};
          var set = {};
          (out[dbName][sn] || []).forEach(function (k) { set[k] = 1; });
          stores[sn].forEach(function (k) { set[k] = 1; });
          out[dbName][sn] = Object.keys(set);
        }
      }
    }
    absorb(a); absorb(b);
    return out;
  }
  function cloudSaveKeysFor(kind, dbs) {
    var kc = cloudLoadKeysCache();
    kc[kind] = {};
    (dbs || []).forEach(function (db) { kc[kind][db.name] = cloudDbKeys(db); });
    cloudSaveKeysCache(kc);
  }
  function cloudApplyTombstones(tombstones, dbSpecs) {
    if (!tombstones || typeof tombstones !== 'object') return Promise.resolve();
    var chain = Promise.resolve();
    for (var dbName in tombstones) {
      (function (dbName) {
        var stores = tombstones[dbName];
        var dbSpec = null;
        (dbSpecs || []).forEach(function (d) { if (d.name === dbName) dbSpec = d; });
        if (!dbSpec) return;
        chain = chain.then(function () {
          return openDBEnsure(dbName, (dbSpec.stores || []).map(function (s) {
            return { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
          })).then(function (db) {
            var inner = Promise.resolve();
            for (var sn in stores) {
              (function (sn) {
                var want = {};
                stores[sn].forEach(function (k) { want[k] = 1; });
                var stCfg = null;
                (dbSpec.stores || []).forEach(function (s) { if (s.name === sn) stCfg = s; });
                if (!stCfg || !db.objectStoreNames.contains(sn)) return;
                var kp = (stCfg.keyPath === undefined ? null : stCfg.keyPath);
                inner = inner.then(function () {
                  return new Promise(function (res) {
                    var tx = db.transaction(sn, 'readwrite');
                    var st = tx.objectStore(sn);
                    var g = st.getAll();
                    g.onsuccess = function () {
                      (g.result || []).forEach(function (v) {
                        try {
                          if (kp != null && v && v[kp] !== undefined && want['k:' + String(v[kp])]) st.delete(v[kp]);
                        } catch (_) {}
                      });
                      if (kp == null) {
                        var gk = st.getAllKeys();
                        gk.onsuccess = function () {
                          (gk.result || []).forEach(function (k) {
                            if (want['o:' + String(k)]) { try { st.delete(k); } catch (_) {} }
                          });
                        };
                      }
                    };
                    g.onerror = function () {};
                    tx.oncomplete = function () { res(); };
                    tx.onerror = function () { res(); };
                  });
                });
              })(sn);
            }
            return inner.then(function () { db.close(); }).catch(function () { try { db.close(); } catch (_) {} });
          }).catch(function () {});
        });
      })(dbName);
    }
    return chain;
  }

  /* localStorage keys jo sync nahi hone (engine internals + per-device sessions) */
  var CLOUD_LS_SKIP = /^velvet_(sync_ping|cloud_revs|cloud_last_|cloud_config_override|session_v3)/;

  function cloudLsSnapshot() {
    var out = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || CLOUD_LS_SKIP.test(k)) continue;
        out[k] = localStorage.getItem(k);
      }
    } catch (_) {}
    return out;
  }

  function cloudApplyLs(ls) {
    if (!ls || typeof ls !== 'object') return 0;
    var n = 0;
    for (var k in ls) {
      if (!Object.prototype.hasOwnProperty.call(ls, k)) continue;
      if (CLOUD_LS_SKIP.test(k)) continue;
      try {
        if (localStorage.getItem(k) !== ls[k]) { localStorage.setItem(k, ls[k]); n++; }
      } catch (_) {}
    }
    return n;
  }

  var cloudState = {
    revs: { data: 0, media: 0 },
    dirty: {},        /* kind -> true (pending push) */
    pushing: {},
    pulling: {},      /* kind -> true (pull already chal raha hai — overlap guard) */
    rawCache: {},     /* kind -> last downloaded raw text (pic-resolve retry ke liye) */
    picReg: {},
    picPending: [],   /* hashes jo abhi bhi fetch nahi hui (agla pull try karega) */
    picBusy: {},      /* kind -> true (background pic-fetch chal raha hai) */
    applyChain: null, /* processPayload serialization — do applies kabhi race nahi karte */
    online: null,     /* null=unknown, true, false */
    lastPull: null,
    lastPush: null,
    booted: false,
    remoteHasData: false,
    bootPromise: null,
    timers: { push: null, poll: null },
    applying: false
  };

  /* Stamp ordinary app writes so concurrent devices can resolve same-record
     edits deterministically. Cloud restores are not treated as new edits. */
  (function installRecordVersioning() {
    try {
      var proto = IDBObjectStore.prototype;
      ['put', 'add'].forEach(function (method) {
        var original = proto[method];
        if (typeof original !== 'function' || original.__velvetStamped) return;
        var wrapped = function (value, key) {
          var next = value;
          if (!cloudState.applying && value && typeof value === 'object' &&
              !Array.isArray(value) && !(value instanceof Blob)) {
            try {
              next = Object.assign({}, value, { _velvetSyncUpdatedAt: Date.now() });
            } catch (_) {}
          }
          return arguments.length > 1 ? original.call(this, next, key) : original.call(this, next);
        };
        wrapped.__velvetStamped = true;
        proto[method] = wrapped;
      });
    } catch (e) { console.warn('[CLOUD] record versioning unavailable:', e); }
  })();

  function cloudLoadCache() {
    try {
      var r = JSON.parse(localStorage.getItem('velvet_cloud_revs') || '{}');
      ['data', 'media'].forEach(function (k) { if (typeof r[k] === 'number') cloudState.revs[k] = r[k]; });
    } catch (_) {}
  }
  function cloudSaveCache() {
    try { localStorage.setItem('velvet_cloud_revs', JSON.stringify(cloudState.revs)); } catch (_) {}
  }

  function cloudKindOf(dbName) {
    if (CLOUD_DATA_DBS.indexOf(dbName) !== -1) return 'data';
    if (CLOUD_MEDIA_DBS.indexOf(dbName) !== -1) return 'media';
    return null;
  }

  function cloudNotify() {
    try {
      var tok = String(Date.now()) + Math.random().toString(36).slice(2);
      localStorage.setItem('velvet_sync_ping', tok);
      if (typeof BroadcastChannel !== 'undefined') {
        try { new BroadcastChannel('velvet_sync').postMessage({ type: 'DATA_CHANGED', token: tok }); } catch (_) {}
      }
    } catch (_) {}
    try { window.dispatchEvent(new CustomEvent('velvet-cloud-update', { detail: { at: Date.now() } })); } catch (_) {}
  }

  function cloudReadDbSnapshot(dbName) {
    var spec = null;
    BACKUP_DB_CONFIGS.forEach(function (s) { if (s.name === dbName) spec = s; });
    if (!spec) return Promise.resolve(null);
    return openDBEnsure(spec.name, spec.stores).then(function (db) {
      var storeNames = [];
      for (var i = 0; i < db.objectStoreNames.length; i++) storeNames.push(db.objectStoreNames[i]);
      return Promise.all(storeNames.map(function (sn) { return readStoreFull(db, sn); }))
        .then(function (stores) { db.close(); return { name: spec.name, stores: stores }; })
        .catch(function (e) { try { db.close(); } catch (_) {} throw e; });
    });
  }

  function cloudApplyDb(dbSpec) {
    if (!dbSpec || !dbSpec.name || !Array.isArray(dbSpec.stores)) return Promise.resolve();
    var cfg = dbSpec.stores.map(function (s) {
      return { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
    });
    return openDBEnsure(dbSpec.name, cfg).then(function (db) {
      cloudState.applying = true;
      var chain = Promise.resolve();
      dbSpec.stores.forEach(function (s) {
        if (!db.objectStoreNames.contains(s.name)) return;
        chain = chain.then(function () {
          return storeClear(db, s.name).then(function () {
            var pc = Promise.resolve();
            (s.records || []).forEach(function (r) {
              pc = pc.then(function () {
                try {
                  if (s.keyPath == null && r.k !== undefined && r.k !== null) return storePut(db, s.name, r.v, r.k);
                  return storePut(db, s.name, r.v);
                } catch (_) { return Promise.resolve(); }
              }).catch(function () { return null; }); /* ek record fail ho to baqi records phir bhi apply hon */
            });
            return pc;
          });
        });
      });
      return chain.then(function () { cloudState.applying = false; db.close(); });
    }).catch(function (err) { cloudState.applying = false; console.error('[CLOUD] apply ' + dbSpec.name, err); });
  }

  function cloudApplyMerged(kind, payload) {
    var chain = Promise.resolve();
    if (kind === 'data' && payload.localStorage) cloudApplyLs(payload.localStorage);
    (payload.databases || []).forEach(function (dbSpec) {
      chain = chain.then(function () { return cloudApplyDb(dbSpec); });
    });
    return chain.then(function () {
      return cloudApplyTombstones(payload.tombstones, payload.databases);
    }).then(function () {
      var snaps = [];
      var read = Promise.resolve();
      (payload.databases || []).forEach(function (dbSpec) {
        read = read.then(function () {
          return cloudReadDbSnapshot(dbSpec.name).then(function (snap) { if (snap) snaps.push(snap); });
        });
      });
      return read.then(function () {
        cloudSaveKeysFor(kind, snaps);
        cloudNotify();
      });
    });
  }

  function cloudFetchJSON(url, opts) {
    return fetch(url, opts).then(function (res) {
      if (!res.ok) {
        var e = new Error('HTTP ' + res.status);
        e.status = res.status;
        throw e;
      }
      return res.text().then(function (t) {
        try { return JSON.parse(t); } catch (_) { return null; }
      });
    });
  }

  function cloudPush(kind) {
    var id = cloudIds()[kind];
    var url = cloudUrlFor(kind);
    if (!id || !url) return Promise.resolve({ skipped: 'no-id' });
    if (cloudState.pushing[kind]) return Promise.resolve({ skipped: 'busy' });
    cloudState.pushing[kind] = true;
    var dbs = (kind === 'data' ? CLOUD_DATA_DBS : CLOUD_MEDIA_DBS);
    var chain = Promise.resolve();
    var snapshots = [];
    dbs.forEach(function (n) {
      chain = chain.then(function () {
        return cloudReadDbSnapshot(n).then(function (snap) { if (snap) snapshots.push(snap); });
      });
    });
    return chain.then(function () {
      var payload = {
        app: 'velvet-cloud-sync',
        kind: kind,
        rev: cloudState.revs[kind] + 1,
        updatedAt: new Date().toISOString(),
        databases: snapshots
      };
      if (kind === 'data') payload.localStorage = cloudLsSnapshot();
      payload.tombstones = cloudDeletedTombstones(kind, snapshots);
      /* MERGE push: remote ka data parho → union karo → phir likho
         (har device apna data push kare, sab ka data judta jaye) */
      return cloudReadRemoteGuarded(kind).then(function (rg) {
        if (rg.failed) return { ok: false, error: 'cloud parh nahi saka — push cancel (clobber guard)' };
        var remote = rg.remote;
        var merged = cloudMergePayloads(payload, remote);
        var curKeys = {};
        snapshots.forEach(function (db) { curKeys[db.name] = cloudDbKeys(db); });
        merged.tombstones = cloudPruneTombstones(merged.tombstones, curKeys, cloudSeenTombstones(kind));
        var doneRev = merged.rev;
        return cloudWriteMerged(kind, merged).then(function () {
          return cloudApplyMerged(kind, merged).then(function () {
          cloudState.revs[kind] = doneRev;
          cloudSaveCache();
          cloudState.online = true;
          cloudState.lastPush = new Date().toISOString();
          try { localStorage.setItem('velvet_cloud_last_' + kind, merged.updatedAt); } catch (_) {}
          delete cloudState.dirty[kind];
          VS.toast && VS.toast('☁️ Cloud pe save ho gaya (' + kind + ')', 'success');
          /* per-DB record counts — user khud dekh sake kya upload hua */
          var counts = [];
          (merged.databases || []).forEach(function (d) {
            var recs = 0, pics = 0;
            (d.stores || []).forEach(function (st) {
              (st.records || []).forEach(function (r) {
                recs++;
                try { if (JSON.stringify(r.v || r).indexOf('data:image') !== -1) pics++; } catch (_) {}
              });
            });
            counts.push({ name: d.name, recs: recs, pics: pics });
          });
          return { ok: true, counts: counts };
          });
        });
      });
    }).catch(function (err) {
      cloudState.online = false;
      console.warn('[CLOUD] push failed (' + kind + '):', err.message);
      return { ok: false, error: err.message };
    }).then(function (r) {
      delete cloudState.pushing[kind];
      return r;
    });
  }

  function cloudPull(kind, force) {
    if (cloudState.pulling[kind]) return Promise.resolve({ skipped: 'busy' });
    cloudState.pulling[kind] = true;
    return cloudPullInner(kind, force).then(function (r) {
      cloudState.pulling[kind] = false;
      return r;
    }, function (e) {
      cloudState.pulling[kind] = false;
      throw e;
    });
  }

  function cloudPullInner(kind, force) {
    var url = cloudUrlFor(kind);
    if (!url) return Promise.resolve({ skipped: 'no-id' });

    function processPayload(payload, forceApply) {
      cloudState.online = true;
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.databases)) {
        /* empty blob — cloud khaali hai */
        cloudState.revs[kind] = Math.max(cloudState.revs[kind], 0);
        return { empty: true };
      }
      var remoteRev = payload.rev || 1;
      if (!force && !forceApply && remoteRev <= cloudState.revs[kind]) return { same: true };
      cloudState.revs[kind] = remoteRev;
      cloudSaveCache();
      cloudState.lastPull = new Date().toISOString();
      if (kind === 'data' && payload.databases.length) cloudState.remoteHasData = true;
      /* SERIALIZED apply — background reapply + poll apply + boot apply kabhi
         ek doosre se takrayen ge (storeClear race = records gayab — kabhi nahi) */
      cloudState.applyChain = (cloudState.applyChain || Promise.resolve()).then(function () {
        /* localStorage mirror bhi sync karo (logos, admin data, building pic …) */
        var lsChanged = cloudApplyLs(payload.localStorage);
        var chain = Promise.resolve();
        payload.databases.forEach(function (dbSpec) { chain = chain.then(function () { return cloudApplyDb(dbSpec); }); });
        return chain.then(function () {
          /* DELETED records bhi sync hon (tombstones) */
          return cloudApplyTombstones(payload.tombstones, payload.databases).then(function () {
            cloudMarkSeenTombstones(kind, payload.tombstones);
            return { applied: payload.databases.map(function (d) { return d.name; }) };
          });
        });
      });
      return cloudState.applyChain.then(function (r) {
        cloudNotify();
        return r;
      }).catch(function (err) {
        console.warn('[CLOUD] apply fail (' + kind + '):', err && err.message);
        return { applied: [] };
      });
    }

    if (cloudIsTextdb()) {
      /* meta → chunks → concat → pics ensure/resolve → processPayload */
      return cloudKvGetJSON(url, '__meta').then(function (meta) {
        if (!meta || typeof meta !== 'object' || !meta.chunks) return { empty: true };
        if (meta.size > PIC_SKIP_SIZE) {
          /* purana bara format — pull skip (naya Export chhota payload likhe ga) */
          cloudState.online = true;
          console.warn('[CLOUD] ' + kind + ' payload bohat bara (' + meta.size + 'B) — skip');
          return { tooBig: true };
        }
        var remoteRev = meta.rev || 1;
        var same = !force && remoteRev <= cloudState.revs[kind];
        if (same) {
          /* rev same — missing pics BACKGROUND me dobara try karo (non-blocking, har poll) */
          var cached = cloudState.rawCache[kind];
          if (!cached || cached.rev !== remoteRev || !(cloudState.picPending || []).length) return { same: true };
          var uniqPending = [];
          (cloudState.picPending || []).forEach(function (h) { if (uniqPending.indexOf(h) === -1) uniqPending.push(h); });
          cloudFetchPicsBackground(uniqPending, meta.picHashes, kind, remoteRev, function (resolved, final) {
            try {
              var p2 = JSON.parse(cached.text);
              cloudWalkStrings(p2, function (s) {
                if (s.indexOf('__vcloudpic:') === -1) return s;
                return s.replace(PIC_TOKEN_RE, function (m, h) { return resolved[h] || m; });
              });
              processPayload(p2, true);
            } catch (_) {}
            if (final) cloudState.picPending = (cloudState.picPending || []).filter(function (h) { return !resolved[h]; });
          });
          return { retrying: true };
        }
        var n = meta.chunks;
        var parts = new Array(n);
        var g = Promise.resolve();
        for (var i = 0; i < n; i++) {
          (function (i2) {
            g = g.then(function () {
              return cloudKvGet(url, '__c' + i2).then(function (t) { parts[i2] = t; });
            });
          })(i);
        }
        return g.then(function () {
          var text = parts.join('');
          var payload = cloudParseChunks(text);
          var hashes = [];
          cloudWalkStrings(payload, function (s) {
            if (s.indexOf('__vcloudpic:') !== -1) s.replace(PIC_TOKEN_RE, function (m, h) { hashes.push(h); return m; });
            return s;
          });
          cloudState.rawCache[kind] = { rev: remoteRev, text: text, hashes: hashes };
          /* STEP 1: jo pics picsDB-cache me hain wo FORAN resolve (0ms — local cache) */
          return cloudPicsHave().then(function (hv) {
            var map = {};
            hashes.forEach(function (h) { if (hv.have[h] && hv.values[h]) map[h] = hv.values[h]; });
            if (Object.keys(map).length) {
              cloudWalkStrings(payload, function (s) {
                if (s.indexOf('__vcloudpic:') === -1) return s;
                return s.replace(PIC_TOKEN_RE, function (m, h) { return map[h] || m; });
              });
            }
            cloudState.picPending = hashes.filter(function (h) { return !hv.have[h]; });
            /* STEP 2: data FORAN apply — pehli nazar me sab kuch (koi wait nahi) */
            return Promise.resolve(processPayload(payload)).then(function (r) {
              /* STEP 3: missing pics BACKGROUND me 12-parallel fetch → page pe apne aap bhar jayengi */
              var missing = hashes.filter(function (h) { return !hv.have[h]; });
              if (missing.length) {
                cloudFetchPicsBackground(missing, meta.picHashes, kind, remoteRev, function (resolved, final) {
                  try {
                    var p2 = JSON.parse(text);
                    cloudWalkStrings(p2, function (s) {
                      if (s.indexOf('__vcloudpic:') === -1) return s;
                      return s.replace(PIC_TOKEN_RE, function (m, h) { return resolved[h] || m; });
                    });
                    processPayload(p2, true);
                  } catch (_) {}
                  if (final) cloudState.picPending = (cloudState.picPending || []).filter(function (h) { return !resolved[h]; });
                });
              }
              return r;
            });
          });
        });
      }).catch(function (err) {
        /* meta "Not Found" (text) → JSON.parse null → empty; warna network error */
        if (err instanceof SyntaxError) {
          cloudState.online = true;
          return { empty: true };
        }
        if (err && err.status === 404) {
          cloudState.online = true;
          return { empty: true };
        }
        cloudState.online = false;
        console.warn('[CLOUD] pull failed (' + kind + '):', err.message);
        return { ok: false, error: err.message };
      });
    }

    return cloudFetchJSON(url, { method: 'GET', cache: 'no-store' }).then(function (payload) {
      return processPayload(payload);
    }).catch(function (err) {
      /* 404 = cloud key abhi khaali hai (kvdb fresh key / deleted blob) → empty treat karo */
      if (err && err.status === 404) {
        cloudState.online = true;
        return { empty: true };
      }
      cloudState.online = false;
      console.warn('[CLOUD] pull failed (' + kind + '):', err.message);
      return { ok: false, error: err.message };
    });
  }

  /* ================= PIC-SPLIT ENGINE =================
     Bari base64 photos (>=3000 chars) payload se nikal ke ALAG cloud keys
     (__pic_<hash>) pe jati hain — data payload chhota rehta hai (KBs),
     photos ek-ek kar ke fetch hoti hain (pehli dafa thora waqt, phir cache). */
  var PIC_DATA_RE = /data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+\/=]{3000,}/g;
  var PIC_TOKEN_RE = /__vcloudpic:([a-z0-9]+)__/g;
  var PIC_CHUNK = 700 * 1024;            /* ek pic-key max (1MB limit se neeche) */
  var PIC_SKIP_SIZE = 12 * 1024 * 1024;  /* payload isse bara → pull skip (purana bara format) */
  var PIC_BUDGET = 12000;                /* ek pull me max itna pics fetch (baaki agle pull pe) */

  function cloudPicHash(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'p' + (h >>> 0).toString(36) + 'l' + s.length.toString(36);
  }

  function cloudWalkStrings(obj, fn) {
    if (typeof obj === 'string') return fn(obj);
    if (obj && typeof obj === 'object') {
      if (Array.isArray(obj)) { for (var i = 0; i < obj.length; i++) obj[i] = cloudWalkStrings(obj[i], fn); return obj; }
      for (var k in obj) { if (Object.prototype.hasOwnProperty.call(obj, k)) obj[k] = cloudWalkStrings(obj[k], fn); }
      return obj;
    }
    return obj;
  }

  function cloudPicsDb() {
    return new Promise(function (resolve, reject) {
      var r = indexedDB.open('VelvetCloudPicsDB', 1);
      r.onupgradeneeded = function () { try { r.result.createObjectStore('pics'); } catch (_) {} };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }

  function cloudPicsHave() {
    return cloudPicsDb().then(function (db) {
      return new Promise(function (res) {
        var st = db.transaction('pics', 'readonly').objectStore('pics');
        var gk = st.getAllKeys();
        var g = st.getAll();
        var done = 0, keys = null, vals = null;
        function finish() {
          done++;
          if (done < 2) return;
          db.close();
          var out = { have: {}, values: {} };
          (keys || []).forEach(function (k, i2) { out.have[k] = true; out.values[k] = (vals || [])[i2]; });
          res(out);
        }
        gk.onsuccess = function () { keys = gk.result; finish(); };
        g.onsuccess = function () { vals = g.result; finish(); };
        gk.onerror = function () { keys = []; finish(); };
        g.onerror = function () { vals = []; finish(); };
      });
    }).catch(function () { return { have: {}, values: {} }; });
  }

  function cloudFetchOnePic(hash, pieceCount, kind) {
    var url = cloudUrlFor(kind || 'data');
    var n = pieceCount || 1;
    var parts = new Array(n);
    var g = Promise.resolve();
    for (var p = 0; p < n; p++) {
      (function (p2) {
        g = g.then(function () {
          return cloudKvGet(url, '__pic_' + hash + ((n > 1) ? ('__' + p2) : ''))
            .then(function (t) { if (!t) throw new Error('pic khaali'); parts[p2] = t; });
        });
      })(p);
    }
    return g.then(function () { return parts.join(''); });
  }

  /* payload me jo pics chahiye wo picsDB/cloud se lao (12s budget — baqi agle pull pe) */
  function cloudEnsurePics(hashes, registry, budget, kind) {
    var uniq = [];
    (hashes || []).forEach(function (h) { if (uniq.indexOf(h) === -1) uniq.push(h); });
    if (!uniq.length) return Promise.resolve({ map: {}, fetched: 0, pending: [] });
    var deadline = Date.now() + (budget || PIC_BUDGET);
    return cloudPicsHave().then(function (hv) {
      var map = {};
      uniq.forEach(function (h) { if (hv.have[h] && hv.values[h]) map[h] = hv.values[h]; });
      var missing = uniq.filter(function (h) { return !map[h]; });
      var fetched = 0;
      var g = Promise.resolve();
      missing.forEach(function (h) {
        g = g.then(function () {
          if (Date.now() > deadline) return;
          return cloudFetchOnePic(h, registry && registry[h], kind).then(function (val) {
            map[h] = val; fetched++;
            return cloudPicsDb().then(function (db) {
              return new Promise(function (res) {
                var tx = db.transaction('pics', 'readwrite');
                try { tx.objectStore('pics').put(val, h); } catch (_) { db.close(); res(); return; }
                tx.oncomplete = function () { db.close(); res(); };
                tx.onerror = function () { db.close(); res(); };
              });
            });
          }).catch(function () { /* pic abhi nahi mili — token rehne do, agla pull try karega */ });
        });
      });
      return g.then(function () {
        var pending = uniq.filter(function (h) { return !map[h]; });
        return { map: map, fetched: fetched, pending: pending };
      });
    });
  }

  /* BACKGROUND pic-fetch: parallel 6, data pehle apply ho chuka hota hai —
     pics batch-batch ke baad page pe apne aap bhar jati hain.
     reapplyFn = pull-flow ka re-apply (processPayload closure) */
  function cloudFetchPicsBackground(missing, registry, kind, rev, reapplyFn) {
    if (!missing || !missing.length) return;
    if (cloudState.picBusy[kind]) return;
    cloudState.picBusy[kind] = true;
    var idx = 0, done = 0, resolved = {}, failed = {};
    var WORKERS = 20; /* 20 pics ek saath — super fast */
    function cachePic(h, val) {
      return cloudPicsDb().then(function (db) {
        return new Promise(function (res) {
          var tx = db.transaction('pics', 'readwrite');
          try { tx.objectStore('pics').put(val, h); } catch (_) { db.close(); res(); return; }
          tx.oncomplete = function () { db.close(); res(); };
          tx.onerror = function () { db.close(); res(); };
        });
      }).catch(function () {});
    }
    function worker() {
      if (idx >= missing.length) return Promise.resolve();
      var h = missing[idx++];
      return cloudFetchOnePic(h, registry && registry[h], kind).then(function (v) {
        resolved[h] = v;
        return cachePic(h, v);
      }).catch(function () { failed[h] = 1; return null; }).then(function () {
        done++;
        if (done % 20 === 0 || done === missing.length) { try { reapplyFn(resolved, done === missing.length); } catch (_) {} }
        return worker();
      });
    }
    var starters = [];
    for (var w = 0; w < Math.min(WORKERS, missing.length); w++) starters.push(worker());
    Promise.all(starters).then(function () {
      cloudState.picBusy[kind] = false;
      Object.keys(failed).forEach(function (h) { cloudMarkBrokenPic(h); }); /* repair ke liye mark */
    });
  }

  /* BROKEN PIC registry: jo pics cloud se fetch hi nahi ho rahin (kabhi upload
     adhoora reh gaya) — unko dobara push pe re-upload karo (LOGO FIX) */
  function cloudBrokenPics() {
    try { return JSON.parse(localStorage.getItem('velvet_cloud_picbroken') || '{}') || {}; } catch (_) { return {}; }
  }
  function cloudMarkBrokenPic(h) {
    try { var b = cloudBrokenPics(); b[h] = 1; localStorage.setItem('velvet_cloud_picbroken', JSON.stringify(b)); } catch (_) {}
  }
  function cloudClearBrokenPic(h) {
    try { var b = cloudBrokenPics(); delete b[h]; localStorage.setItem('velvet_cloud_picbroken', JSON.stringify(b)); } catch (_) {}
  }

  /* kisi bhi merged payload ko cloud pe likho (textdb chunked ya jsonblob PUT) */
  function cloudWriteMerged(kind, merged) {
    var url = cloudUrlFor(kind);
    /* IMPORTANT: deep-clone — tokens sirf clone pe lagte hain, asli merged
       (jis se uploadFragments apne device pe data apply karti hai) salamat rehta hai */
    try { merged = JSON.parse(JSON.stringify(merged)); } catch (_) {}
    var rev = merged.rev, updatedAt = merged.updatedAt;
    var pics = {};
    if (kind === 'data' || kind === 'media') {
      /* bari pics nikalo — payload chhota ho jayega (dono blobs pe) */
      merged = cloudWalkStrings(merged, function (s) {
        if (s.indexOf('data:image') === -1) return s;
        return s.replace(PIC_DATA_RE, function (m) { var h = cloudPicHash(m); pics[h] = m; return '__vcloudpic:' + h + '__'; });
      });
    }
    var body = JSON.stringify(merged);
    if (cloudIsTextdb()) {
      /* textdb.dev: POST, ~1MB limit → 800KB chunks + meta key (meta last = push complete) */
      var CHUNK = 800 * 1024;
      function writeChunks(b, metaExtra) {
        var nChunks = Math.ceil(b.length / CHUNK);
        var write = Promise.resolve();
        for (var ci = 0; ci < nChunks; ci++) {
          (function (i2) {
            write = write.then(function () {
              return cloudKvSet(url, '__c' + i2, b.substr(i2 * CHUNK, CHUNK), 'text/plain');
            });
          })(ci);
        }
        return write.then(function () {
          var meta = { app: 'velvet-cloud-sync', kind: kind, rev: rev, updatedAt: updatedAt, chunks: nChunks, size: b.length };
          if (metaExtra) { for (var mk in metaExtra) meta[mk] = metaExtra[mk]; }
          return cloudKvSet(url, '__meta', JSON.stringify(meta), 'application/json');
        });
      }
      /* purani pic-registry parho (SIRF isi blob ki — kind-scoped) → nayi pics upload karo → chhota payload + meta */
      return cloudKvGetJSON(url, '__meta').catch(function () { return null; }).then(function (oldMeta) {
        var reg = (oldMeta && oldMeta.picHashes && typeof oldMeta.picHashes === 'object') ? JSON.parse(JSON.stringify(oldMeta.picHashes)) : {};
        var broken = cloudBrokenPics();
        var w = Promise.resolve();
        var newReg = {};
        Object.keys(pics).forEach(function (h) {
          var val = pics[h];
          var n = Math.max(1, Math.ceil(val.length / PIC_CHUNK));
          newReg[h] = n;
          if (reg[h] === n && !broken[h]) return; /* skip — magar BROKEN pic hamesha re-upload */
          for (var p = 0; p < n; p++) {
            (function (p2) {
              w = w.then(function () {
                return cloudKvSet(url, '__pic_' + h + ((n > 1) ? ('__' + p2) : ''), val.substr(p2 * PIC_CHUNK, PIC_CHUNK), 'text/plain');
              });
            })(p);
          }
        });
        var finalReg = Object.assign({}, reg, newReg);
        cloudState.picReg = finalReg;
        try { localStorage.setItem('velvet_cloud_picreg', JSON.stringify(finalReg)); } catch (_) {}
        return w.then(function () {
          Object.keys(pics).forEach(function (h) { if (broken[h] && newReg[h]) cloudClearBrokenPic(h); });
          return writeChunks(body, { picHashes: finalReg });
        });
      });
    }
    return cloudFetchJSON(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: body
    });
  }

  /* ================= BACKUP FILE DETECT (khud pehchano) =================
     Gateway + tracker + candidates modules sab isi se file pehchante hain. */
  function cloudDetectBackupFile(data) {
    var out = { databases: [], localStorage: {} };
    /* cloud payload khud */
    if (data && data.app === 'velvet-cloud-sync' && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'Cloud payload'; out.info = data.databases.length + ' database(s)'; return out;
    }
    /* TOTAL SYSTEM BACKUP (gateway Export) */
    if (data && data.app === 'THE VELVET — TOTAL SYSTEM BACKUP' && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'TOTAL SYSTEM BACKUP'; out.info = data.databases.length + ' database(s)'; return out;
    }
    /* koi aur total-backup variant */
    if (data && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'Backup (databases)'; out.info = data.databases.length + ' database(s)'; return out;
    }
    /* BMS members array */
    if (data && Array.isArray(data)) {
      out.databases = [{ name: 'VelvetClubDB', stores: [{ name: 'members', keyPath: 'id', autoIncrement: true, indexes: [], records: data.map(function (m, i) {
        var o = (m && typeof m === 'object') ? m : { value: m };
        if (o.id === undefined || o.id === null) o.id = 50000 + i;
        return { k: null, v: o };
      }) }] }];
      out.label = 'BMS members'; out.info = data.length + ' records'; return out;
    }
    /* Queens archive (eras + photos) */
    if (data && Array.isArray(data.eras)) {
      var qdb = { name: 'VelvetClubPhotoDB', stores: [
        { name: 'portraits', keyPath: null, autoIncrement: false, indexes: [], records: [] },
        { name: 'archive', keyPath: null, autoIncrement: false, indexes: [], records: [] }
      ] };
      (data.photos || []).forEach(function (p) { if (p && p.key != null && p.val) qdb.stores[0].records.push({ k: p.key, v: p.val }); });
      qdb.stores[1].records.push({ k: 'eras', v: data.eras });
      out.databases.push(qdb);
      out.label = 'Hall of Queens archive'; out.info = data.eras.length + ' eras, ' + (data.photos || []).length + ' photos';
      return out;
    }
    /* Admin/users backup */
    if (data && Array.isArray(data.usersList)) {
      out.localStorage['velvet_users_data'] = JSON.stringify(data.usersList);
      if (data.adminAuth) out.localStorage['velvet_admin_auth'] = JSON.stringify(data.adminAuth);
      if (data.logo) out.localStorage['velvet_logo'] = data.logo;
      out.label = 'Admin/users backup'; out.info = data.usersList.length + ' users'; return out;
    }
    /* ROSTER TRACKER backup (Velvet_Club_Full_Backup_*.json) */
    if (data && (data.state || Array.isArray(data.members)) && !data.app && !data.candidates && !data.eras) {
      var st = (data.state && typeof data.state === 'object') ? data.state : { members: data.members };
      try { st = JSON.parse(JSON.stringify(st)); } catch (_) { return null; }
      var photos = [];
      (st.members || []).forEach(function (m) {
        if (m && typeof m.photo === 'string' && m.photo.indexOf('data:image') === 0 && m.id !== undefined && m.id !== null) {
          photos.push({ k: m.id, v: m.photo });
          m.photo = '__idb__';
        } else if (m) {
          m.photo = m.photo ? '__idb__' : '';
        }
      });
      var tdb = { name: 'VelvetRosterTrackerDB', stores: [
        { name: 'state', keyPath: null, autoIncrement: false, indexes: [], records: [{ k: 'velvet_club_tracker_v2', v: st }] },
        { name: 'photos', keyPath: null, autoIncrement: false, indexes: [], records: photos }
      ] };
      if (data.logo && String(data.logo).indexOf('data:image') === 0) tdb.stores[0].records.push({ k: 'velvet_club_logo_v1', v: data.logo });
      out.databases.push(tdb);
      out.label = 'Roster Tracker backup';
      out.info = (st.members || []).length + ' members, ' + photos.length + ' photos';
      return out;
    }
    /* NEON VAULT console backup (velvet-backup-*.json: users/approvals/elections/…) */
    if (data && (Array.isArray(data.users) || Array.isArray(data.approvals)) && !data.app && !data.candidates && !data.eras && !data.usersList) {
      function kpRecs(arr) {
        return (arr || []).filter(function (o) { return o && typeof o === 'object'; }).map(function (o) { return { k: null, v: o }; });
      }
      var ndb = { name: 'NeonVaultDB', stores: [
        { name: 'users', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.users) },
        { name: 'approvals', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.approvals) },
        { name: 'elections', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.elections) },
        { name: 'complaints', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.complaints) },
        { name: 'notices', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.notices) },
        { name: 'notifications', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.notifications) },
        { name: 'mgmtMessages', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.mgmtMessages) },
        { name: 'memberMessages', keyPath: 'id', autoIncrement: true, indexes: [], records: kpRecs(data.memberMessages) }
      ] };
      out.databases.push(ndb);
      if (data.logo && String(data.logo).indexOf('data:image') === 0) out.localStorage['valvut_logo'] = data.logo;
      out.label = 'Neon Vault backup';
      out.info = (data.users || []).length + ' users, ' + (data.approvals || []).length + ' approvals';
      return out;
    }
    /* CANDIDATES PORTAL backup (velvet-candidates-backup-*.json) */
    if (data && (Array.isArray(data.candidates) || Array.isArray(data.adminProfiles)) && Array.isArray(data.settings) && !data.app) {
      function kpStore(n, arr, kp) {
        return { name: n, keyPath: kp, autoIncrement: false, indexes: [], records: arr.filter(function (o) { return o && typeof o === 'object'; }).map(function (o) { return { k: null, v: o }; }) };
      }
      var cdb = { name: 'VelvetPortalDB', stores: [] };
      if (Array.isArray(data.candidates)) cdb.stores.push(kpStore('candidates', data.candidates, 'id'));
      if (Array.isArray(data.adminProfiles)) cdb.stores.push(kpStore('adminProfiles', data.adminProfiles, 'id'));
      if (Array.isArray(data.settings)) cdb.stores.push(kpStore('settings', data.settings, 'key'));
      if (!cdb.stores.length) return null;
      out.databases.push(cdb);
      out.label = 'Candidates portal backup';
      out.info = (data.candidates || []).length + ' candidates, ' + (data.adminProfiles || []).length + ' profiles';
      return out;
    }
    return null;
  }

  /* MODULE-WISE upload: sirf usi module ka DB snapshot → merge → cloud */
  var CLOUD_MODULE_DBS = {
    console: { data: ['NeonVaultDB'], label: 'Neon Vault Console' },
    bms:     { data: ['VelvetClubDB'], label: 'BMS' },
    queens:  { media: ['VelvetClubPhotoDB'], label: 'Hall of Queens' },
    rest:    { data: ['VelvetPortalDB', 'VelvetSystemDB'], media: ['VelvetRosterTrackerDB'],
               ls: ['velvet_users_data', 'velvet_admin_auth', 'velvet_logo', 'valvut_logo', 'velvet_landing_building'],
               label: 'Baqi Sara' }
  };

  function cloudPushModule(name) {
    var spec = CLOUD_MODULE_DBS[name];
    if (!spec) return Promise.resolve({ ok: false, error: 'unknown module: ' + name });
    var kinds = [];
    if (spec.data && spec.data.length) kinds.push('data');
    if (spec.media && spec.media.length) kinds.push('media');
    return Promise.all(kinds.map(function (kind) {
      var chain = Promise.resolve();
      var snapshots = [];
      (spec[kind] || []).forEach(function (n) {
        chain = chain.then(function () {
          return cloudReadDbSnapshot(n).then(function (snap) { if (snap) snapshots.push(snap); });
        });
      });
      return chain.then(function () {
        return cloudReadRemoteGuarded(kind).then(function (rg) {
          if (rg.failed) return { ok: false, error: 'cloud parh nahi saka — push cancel (clobber guard)' };
          var remote = rg.remote;
          var payload = {
            app: 'velvet-cloud-sync', kind: kind,
            rev: cloudState.revs[kind] + 1,
            updatedAt: new Date().toISOString(),
            databases: snapshots
          };
          if (kind === 'data') {
            payload.localStorage = {};
            (spec.ls || []).forEach(function (k) {
              try { var v = localStorage.getItem(k); if (v) payload.localStorage[k] = v; } catch (_) {}
            });
          }
          payload.tombstones = cloudDeletedTombstones(kind, snapshots);
          var merged = cloudMergePayloads(payload, remote);
          var curKeys = {};
          snapshots.forEach(function (db) { curKeys[db.name] = cloudDbKeys(db); });
          merged.tombstones = cloudPruneTombstones(merged.tombstones, curKeys, cloudSeenTombstones(kind));
          return cloudWriteMerged(kind, merged).then(function () {
            return cloudApplyMerged(kind, merged).then(function () {
            cloudState.revs[kind] = merged.rev;
            cloudSaveCache();
            cloudState.online = true;
            cloudState.lastPush = new Date().toISOString();
            try { localStorage.setItem('velvet_cloud_last_' + kind, merged.updatedAt); } catch (_) {}
            var counts = (merged.databases || []).map(function (d) {
              var recs = 0, pics = 0;
              (d.stores || []).forEach(function (st) {
                (st.records || []).forEach(function (r) {
                  recs++;
                  try { var vs = JSON.stringify(r.v || r); if (vs.indexOf('data:image') !== -1 || vs.indexOf('__vcloudpic:') !== -1) pics++; } catch (_) {}
                });
              });
              return { name: d.name, recs: recs, pics: pics };
            });
            return { ok: true, counts: counts };
            });
          });
        });
      });
    })).then(function (results) {
      delete cloudState.dirty.data; delete cloudState.dirty.media;
      cloudNotify(); /* isi device pe bhi turant apply/refresh */
      var counts = [];
      results.forEach(function (r) { if (r && r.ok) counts = counts.concat(r.counts); });
      return { ok: true, counts: counts };
    }).catch(function (err) {
      return { ok: false, error: err.message };
    });
  }

  function cloudSchedulePush(kind) {
    if (cloudState.dirty[kind]) return;
    cloudState.dirty[kind] = true;
    clearTimeout(cloudState.timers.push);
    cloudState.timers.push = setTimeout(function () {
      ['data', 'media'].forEach(function (k) {
        if (!cloudState.dirty[k]) return;
        cloudPush(k).then(function (r) {
          if (r && (r.skipped === 'busy' || r.ok === false)) {
            clearTimeout(cloudState.timers['retry_' + k]);
            cloudState.timers['retry_' + k] = setTimeout(function () {
              if (cloudState.dirty[k] && navigator.onLine) cloudPush(k);
            }, r.skipped === 'busy' ? 900 : 3000);
          }
        }).catch(function () {
          clearTimeout(cloudState.timers['retry_' + k]);
          cloudState.timers['retry_' + k] = setTimeout(function () {
            if (cloudState.dirty[k] && navigator.onLine) cloudPush(k);
          }, 3000);
        });
      });
    }, 500);
  }

  function cloudBoot() {
    if (cloudState.booted) return;
    cloudState.booted = true;
    cloudLoadCache();
    var ids = cloudIds();
    cloudState.bootPromise = new Promise(function (resolve) {
      if (!ids.data && !ids.media) { resolve({ hasData: false, configured: false }); return; } /* setup nahi hua — offline mode */
      /* 1) pull dono blobs — FORCE: refresh pe bhi pics picsDB-cache se restore hon */
      Promise.all([cloudPull('data', true), cloudPull('media', true)]).then(function (res) {
        var dataRes = res[0] || {}, mediaRes = res[1] || {};
        resolve({ hasData: !!cloudState.remoteHasData, configured: true });
        /* 2) agar cloud khaali hai aur local pe data hai → pehli dafa auto-upload */
        var emptyCloud = (dataRes.empty || !ids.data) && (mediaRes.empty || !ids.media);
        if (emptyCloud) {
          /* First device may only have applications, BMS or roster data.
             Upload every configured database, not only when NeonVaultDB has users. */
          cloudPush('data');
          cloudPush('media');
        }
      }).catch(function () { cloudState.online = false; resolve({ hasData: false, configured: true }); });
    });
    /* 3) polling loop */
    cloudState.timers.poll = setInterval(function () {
      if (!navigator.onLine) return;
      var ids2 = cloudIds();
      if (!ids2.data && !ids2.media) return;
      var pending = cloudState.dirty['data'] || cloudState.dirty['media'];
      if (pending) {
        /* push pehle hoga — lekin agar pehle push fail ho gaya tha to dirty flag atka reh jata tha
           aur device naya data lena band kar deta tha. Ab har poll pe dobara push try hota hai. */
        ['data', 'media'].forEach(function (k) {
          if (cloudState.dirty[k] && !cloudState.pushing[k]) cloudPush(k).catch(function () {});
        });
        return;
      }
      cloudPull('data');
      cloudPull('media');
    }, 2500);
  }

  var cloudApi = {
    markDirty: function (dbName) {
      var kind = cloudKindOf(dbName);
      if (!kind) return;
      cloudSchedulePush(kind);
    },
    kindOf: cloudKindOf,
    push: function (kind) { return cloudPush(kind === 'media' ? 'media' : 'data'); },
    pushAll: function () { return Promise.all([cloudPush('data'), cloudPush('media')]); },
    /* module-wise: 'console' | 'bms' | 'queens' | 'rest' */
    pushModule: function (name) { return cloudPushModule(name); },
    /* backup file khud-pehchan (gateway + modules) */
    detectBackupFile: function (data) { return cloudDetectBackupFile(data); },
    /* Backup FILES (TOTAL/BMS/Queens/Admin backup JSON) → merge → cloud + local IDB apply */
    uploadFragments: function (frags) {
      var url = cloudUrlFor('data');
      if (!url) return Promise.resolve({ ok: false, error: 'cloud config nahi hai (velvet-cloud-config.js)' });
      if (cloudState.pushing.data || cloudState.pushing.media) return Promise.resolve({ ok: false, error: 'sync chal raha hai — 2 sec baad dobara dabao' });
      cloudState.pushing.data = true; cloudState.pushing.media = true;
      /* frags ke databases DATA/MEDIA kinds me baanto — same DB kai files me ho to
         cloudMergePayloads se UNION hota hai (kisi file ka data drop nahi hota) */
      var lsAcc = {};
      (frags || []).forEach(function (fr) {
        if (!fr) return;
        var src = fr.localStorage || {};
        for (var k in src) lsAcc[k] = src[k];
      });
      function emptyAcc(kind) {
        return { app: 'velvet-cloud-sync', kind: kind, rev: 0, updatedAt: new Date().toISOString(), databases: [], localStorage: (kind === 'data' ? lsAcc : {}) };
      }
      var dataAcc = emptyAcc('data'), mediaAcc = emptyAcc('media');
      (frags || []).forEach(function (fr) {
        if (!fr) return;
        (fr.databases || []).forEach(function (db) {
          if (!db || !db.name) return;
          if (cloudKindOf(db.name) === 'media') mediaAcc = cloudMergePayloads(mediaAcc, { databases: [db] });
          else dataAcc = cloudMergePayloads(dataAcc, { databases: [db] });
        });
      });
      /* FILE ke DBs mein LOCAL device ka data bhi union karo —
         (warna file ke chhote users doosri devices ke bare users ko replace kar dete) */
      var fileDbNames = [];
      (dataAcc.databases || []).forEach(function (d) { fileDbNames.push(d.name); });
      (mediaAcc.databases || []).forEach(function (d) { fileDbNames.push(d.name); });
      var localUnion = Promise.resolve();
      fileDbNames.forEach(function (dbName) {
        localUnion = localUnion.then(function () {
          return cloudReadDbSnapshot(dbName).then(function (snap) {
            if (!snap || !snap.stores || !snap.stores.length) return;
            var snapRecs = 0;
            snap.stores.forEach(function (st) { snapRecs += (st.records || []).length; });
            if (!snapRecs) return; /* local khaali — kuch nahi jodna */
            if (cloudKindOf(dbName) === 'media') mediaAcc = cloudMergePayloads(mediaAcc, { databases: [snap] });
            else dataAcc = cloudMergePayloads(dataAcc, { databases: [snap] });
          });
        });
      });
      return localUnion.then(function () {
      return Promise.all([
        cloudReadRemoteGuarded('data'),
        cloudReadRemoteGuarded('media')
      ]).then(function (rs) {
        if (rs[0].failed || rs[1].failed) return { ok: false, error: 'cloud parh nahi saka — upload cancel (clobber guard)' };
        var mData = cloudMergePayloads(dataAcc, rs[0].remote);
        var mMedia = cloudMergePayloads(mediaAcc, rs[1].remote);
        return Promise.all([
          cloudWriteMerged('data', mData),
          cloudWriteMerged('media', mMedia)
        ]).then(function () {
          cloudState.revs.data = mData.rev;
          cloudState.revs.media = mMedia.rev;
          cloudSaveCache();
          cloudState.online = true;
          cloudState.lastPush = new Date().toISOString();
          try { localStorage.setItem('velvet_cloud_last_data', mData.updatedAt); } catch (_) {}
          try { localStorage.setItem('velvet_cloud_last_media', mMedia.updatedAt); } catch (_) {}
          delete cloudState.dirty.data; delete cloudState.dirty.media;
          /* isi device ke IndexedDB me bhi apply (jo site pe upload kiya usko bhi data mile) */
          var chain = Promise.resolve();
          (mData.databases || []).forEach(function (d) { chain = chain.then(function () { return cloudApplyDb(d); }); });
          (mMedia.databases || []).forEach(function (d) { chain = chain.then(function () { return cloudApplyDb(d); }); });
          if (mData.localStorage) cloudApplyLs(mData.localStorage);
          cloudSaveKeysFor('data', mData.databases);
          cloudSaveKeysFor('media', mMedia.databases);
          return chain.then(function () {
            cloudNotify();
            function countsOf(merged) {
              return (merged.databases || []).map(function (d) {
                var recs = 0, pics = 0;
                (d.stores || []).forEach(function (st) {
                  (st.records || []).forEach(function (r) {
                    recs++;
                    try { var vs = JSON.stringify(r.v || r); if (vs.indexOf('data:image') !== -1 || vs.indexOf('__vcloudpic:') !== -1) pics++; } catch (_) {}
                  });
                });
                return { name: d.name, recs: recs, pics: pics };
              });
            }
            return { ok: true, counts: countsOf(mData).concat(countsOf(mMedia)) };
          });
        });
      });
      }).catch(function (err) {
        cloudState.online = false;
        return { ok: false, error: err.message };
      }).then(function (r) {
        cloudState.pushing.data = false; cloudState.pushing.media = false;
        return r;
      });
    },
    pullAll: function () { return Promise.all([cloudPull('data', true), cloudPull('media', true)]).then(function (r) { cloudNotify(); return r; }); },
    pull: cloudPull,
    whenReady: function () {
      if (!cloudState.booted) cloudAutoBoot();
      return cloudState.bootPromise || Promise.resolve({ hasData: false, configured: false });
    },
    status: function () {
      var ids = cloudIds();
      return {
        configured: !!(ids.data || ids.media),
        ids: ids,
        online: cloudState.online,
        lastPull: cloudState.lastPull,
        lastPush: cloudState.lastPush,
        revs: Object.assign({}, cloudState.revs)
      };
    },
    createBlobs: function () {
      /* Provider 1: textdb.dev (no-account, POST-writable) → Provider 2: kvdb.io → Provider 3: jsonblob.com */
      function textdbOne() {
        var id = 'vt' + Date.now().toString(36) +
          Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
        if (id.length < 16) return Promise.reject(new Error('id gen fail'));
        return Promise.resolve(id);
      }
      function kvdbOne() {
        return fetch('https://kvdb.io/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ email: 'velvet-cloud@system.local' })
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.text();
        }).then(function (t) {
          var id = (t || '').trim();
          if (!/^[A-Za-z0-9]{10,}$/.test(id)) throw new Error('kvdb bucket ID nahi mili');
          return id;
        });
      }
      function jsonblobOne() {
        var seed = { app: 'velvet-cloud-sync', rev: 0, updatedAt: null, databases: [] };
        return fetch('https://jsonblob.com/api/jsonBlob/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(seed)
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var loc = res.headers.get('Location') || '';
          var m = loc.match(/([a-f0-9]{16,})/i);
          if (!m) throw new Error('Blob ID nahi mila (Location header missing).');
          return m[1];
        });
      }
      return textdbOne().then(function (d) {
        return textdbOne().then(function (m) { return { base: 'https://textdb.dev/api/data/', data: d, media: m }; });
      }).catch(function () {
        return kvdbOne().then(function (d) {
          return kvdbOne().then(function (m) { return { base: 'https://kvdb.io/', data: d, media: m }; });
        }).catch(function () {
          return jsonblobOne().then(function (d) {
            return jsonblobOne().then(function (m) { return { base: 'https://jsonblob.com/api/jsonBlob/', data: d, media: m }; });
          });
        });
      });
    },
    saveOverride: function (cfg) {
      try { localStorage.setItem('velvet_cloud_config_override', JSON.stringify(cfg)); } catch (_) {}
      window.VELVET_CLOUD_OVERRIDE = cfg;
    },
    getOverride: function () {
      try { return JSON.parse(localStorage.getItem('velvet_cloud_config_override') || 'null'); } catch (_) { return null; }
    },
    clearOverride: function () {
      try { localStorage.removeItem('velvet_cloud_config_override'); } catch (_) {}
      try { delete window.VELVET_CLOUD_OVERRIDE; } catch (_) {}
    }
  };

  global.VS = VS;
  VS.cloud = cloudApi;

  function cloudAutoBoot() {
    try { cloudBoot(); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cloudAutoBoot);
  else cloudAutoBoot();

})(window);

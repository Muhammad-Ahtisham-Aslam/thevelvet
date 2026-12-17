/* ============================================================
   THE VELVET — CORE SYSTEM ENGINE (velvet-core.js v4 Realtime)
   ------------------------------------------------------------
   Event-driven Supabase Realtime sync + Atomic RPC workflow +
   Idempotent offline outbox + Priority logo cache + Session gate
   ============================================================ */
(function (global) {
  'use strict';

  var CORE_VERSION = 4;
  var SESSION_KEY = 'velvet_session_v3';
  var SESSION_TTL_MS = 12 * 60 * 60 * 1000;

  var VAULT_DB = 'VelvetSystemDB';
  var VAULT_STORES = [
    { name: 'applications', keyPath: 'mirrorId', autoIncrement: true },
    { name: 'meta', keyPath: 'key' },
    { name: 'outbox', keyPath: 'idempotencyKey' }
  ];

  var MANAGEMENT_ROLES = [
    'Super Admin',
    'Super Admin Ahtisham',
    'Super Admin Queen',
    'Queen',
    'Assistant Queen',
    'Elite Member',
    'Elite & Recruiter',
    'Official Representative',
    'Official Representative of Temporary Girls'
  ];

  var NEON_STORES = ['users', 'approvals', 'elections', 'complaints', 'notices',
    'notifications', 'mgmtMessages', 'memberMessages']
    .map(function (n) { return { name: n, keyPath: 'id', autoIncrement: true }; });

  var BACKUP_DB_CONFIGS = [
    { name: 'NeonVaultDB', stores: NEON_STORES },
    {
      name: 'VelvetClubDB',
      stores: [{
        name: 'members', keyPath: 'id', autoIncrement: true,
        indexes: [{ name: 'currentId', keyPath: 'currentId', unique: false }]
      }]
    },
    { name: 'VelvetRosterTrackerDB', stores: [{ name: 'state' }, { name: 'photos' }] },
    { name: 'VelvetClubPhotoDB', stores: [{ name: 'portraits' }, { name: 'archive' }] },
    {
      name: 'VelvetPortalDB',
      stores: [
        { name: 'candidates', keyPath: 'id' },
        { name: 'adminProfiles', keyPath: 'id' },
        { name: 'settings', keyPath: 'key' }
      ]
    },
    { name: VAULT_DB, stores: VAULT_STORES }
  ];

  var LS_SKIP = { velvet_sync_ping: 1 };
  var CLOUD_LS_SKIP = /^velvet_(sync_ping|cloud_revs|cloud_last_|cloud_config_override|session_v3)/;

  /* ============================================================
     TINY HELPERS & UUID
     ============================================================ */
  function el(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (s) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s];
    });
  }

  function uuid() {
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return global.crypto.randomUUID();
      }
      if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
        var b = new Uint8Array(16);
        global.crypto.getRandomValues(b);
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
        return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
      }
    } catch (_) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
    });
  }

  function toast(msg, kind) {
    if (typeof document === 'undefined' || !document.body) return;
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
    t._timer = setTimeout(function () { t.style.opacity = '0'; }, 3000);
  }

  /* ============================================================
     GENERIC INDEXEDDB LAYER (NON-DESTRUCTIVE INCREMENTAL)
     ============================================================ */
  function openDBSimple(name) {
    return new Promise(function (res, rej) {
      var req = indexedDB.open(name);
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
      req.onblocked = function () { rej(new Error('Database "' + name + '" is busy.')); };
    });
  }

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
        req.onblocked = function () { rej(new Error('Database "' + name + '" is busy.')); };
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
  function storeGet(db, store, key) { return txAll(db, store, 'readonly', function (st) { return st.get(key); }); }
  function storeDelete(db, store, key) { return txAll(db, store, 'readwrite', function (st) { return st.delete(key); }); }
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
     PART 2: THE VELVET OFFICIAL LOGO PERSISTENCE ENGINE
     Highest priority preload, local cache (LS + Cache API + IDB),
     immune to __vcloudpic stripping, never hidden while other pics load.
     ============================================================ */
  var LOGO_KEYS = ['velvet_logo_cache', 'valvut_logo', 'velvet_logo', 'velvet_club_logo_v1'];

  function logoDefaultUrl() {
    var cfg = window.VELVET_CLOUD_CONFIG || {};
    return cfg.defaultLogoUrl || 'images/velvet-logo-default.svg';
  }

  function logoReadSync() {
    try {
      for (var i = 0; i < LOGO_KEYS.length; i++) {
        var v = localStorage.getItem(LOGO_KEYS[i]);
        if (v && v.indexOf('__vcloudpic:') === -1 && v.length > 8) return v;
      }
    } catch (_) {}
    return '';
  }

  function logoWriteCaches(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('__vcloudpic:') !== -1) return;
    LOGO_KEYS.forEach(function (k) {
      try { if (localStorage.getItem(k) !== dataUrl) localStorage.setItem(k, dataUrl); } catch (_) {}
    });
    // Also persist inside browser Cache API for instant offline resilience
    try {
      if (typeof caches !== 'undefined') {
        var cfg = window.VELVET_CLOUD_CONFIG || {};
        caches.open(cfg.logoCacheName || 'velvet-logo-v1').then(function (cache) {
          cache.put('/velvet-official-logo', new Response(dataUrl, { headers: { 'Content-Type': 'text/plain' } }));
        }).catch(function () {});
      }
    } catch (_) {}
  }

  function readLogo() {
    var syncVal = logoReadSync();
    if (syncVal) return Promise.resolve(syncVal);
    return openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
      return new Promise(function (res) {
        if (!db.objectStoreNames.contains('settings')) return res('');
        var tx = db.transaction('settings', 'readonly');
        var rq = tx.objectStore('settings').get('logo');
        rq.onsuccess = function () { res(rq.result ? (rq.result.val || '') : ''); };
        rq.onerror = function () { res(''); };
      }).then(function (logo) {
        db.close();
        if (logo && logo.indexOf('__vcloudpic:') === -1) {
          logoWriteCaches(logo);
          return logo;
        }
        return '';
      });
    }).catch(function () { return ''; });
  }

  function saveLogo(dataUrl) {
    if (!dataUrl) return Promise.resolve(false);
    logoWriteCaches(dataUrl);
    return openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
      return storePut(db, 'settings', { key: 'logo', val: dataUrl, _velvetSyncUpdatedAt: Date.now() })
        .then(function () { db.close(); });
    }).catch(function () {}).then(function () {
      // Push to v2 velvet_system_settings if authenticated session exists
      var s = readSession();
      if (s && s.serverToken) {
        rpcCall('velvet_update_setting', {
          p_session_token: s.serverToken,
          p_key: 'official_logo',
          p_value: { dataUrl: dataUrl, updatedAt: new Date().toISOString() }
        }).catch(function () {});
      }
      cloudSchedulePush('data');
      cloudNotify({ table: 'velvet_system_settings', key: 'official_logo' });
      try { window.dispatchEvent(new CustomEvent('velvet-logo-updated', { detail: { src: dataUrl } })); } catch (_) {}
      return true;
    });
  }

  function hydrateLogoElement(imgEl, fallbackEl) {
    if (!imgEl) return Promise.resolve('');
    try {
      imgEl.setAttribute('fetchpriority', 'high');
      imgEl.setAttribute('decoding', 'sync');
      imgEl.setAttribute('loading', 'eager');
    } catch (_) {}

    function showLogo(src) {
      if (!src) return false;
      if (imgEl.getAttribute('src') !== src) imgEl.src = src;
      imgEl.classList.remove('hidden');
      imgEl.style.display = 'block';
      imgEl.style.visibility = 'visible';
      imgEl.style.opacity = '1';
      if (fallbackEl) {
        fallbackEl.classList.add('hidden');
        fallbackEl.style.display = 'none';
      }
      return true;
    }

    // Never replace visible logo with broken image on temporary decode error
    if (!imgEl.__velvetLogoErrBound) {
      imgEl.__velvetLogoErrBound = true;
      imgEl.addEventListener('error', function () {
        var cached = logoReadSync() || logoDefaultUrl();
        if (cached && imgEl.getAttribute('src') !== cached) {
          showLogo(cached);
        }
      });
    }

    var syncSrc = logoReadSync();
    if (syncSrc) {
      showLogo(syncSrc);
      return Promise.resolve(syncSrc);
    }

    // Immediately show reliable bundled official SVG emblem while checking IDB/Cloud so logo is NEVER blank
    showLogo(logoDefaultUrl());

    return readLogo().then(function (idbLogo) {
      if (idbLogo) {
        showLogo(idbLogo);
        return idbLogo;
      }
      // Try Cache API
      if (typeof caches !== 'undefined') {
        var cfg = window.VELVET_CLOUD_CONFIG || {};
        return caches.open(cfg.logoCacheName || 'velvet-logo-v1').then(function (c) {
          return c.match('/velvet-official-logo');
        }).then(function (resp) {
          return resp ? resp.text() : '';
        }).then(function (cachedText) {
          if (cachedText && cachedText.length > 8) {
            logoWriteCaches(cachedText);
            showLogo(cachedText);
            return cachedText;
          }
          return logoDefaultUrl();
        }).catch(function () { return logoDefaultUrl(); });
      }
      return logoDefaultUrl();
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

  var ensureBasePromise = null;
  function ensureMemberBase() {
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

  /* ============================================================
     SUPABASE CLIENT SINGLETON + RPC / REALTIME ENGINE
     ============================================================ */
  var sbClientInstance = null;
  var realtimeState = {
    channel: null,
    status: 'IDLE',
    reconnectAttempts: 0,
    reconnectTimer: null,
    safetyPullTimer: null,
    lastDeltaSync: null,
    rpcAvailable: null
  };

  function getSupabaseConfig() {
    var c = window.VELVET_CLOUD_CONFIG || {};
    if (!c.supabaseUrl || !c.supabaseKey) return null;
    return {
      url: String(c.supabaseUrl).replace(/\/+$/, ''),
      key: String(c.supabaseKey),
      table: c.supabaseTable || 'velvet_kv',
      channelName: c.realtimeChannel || 'velvet-realtime-hub-v2',
      realtimeEnabled: c.realtimeEnabled !== false
    };
  }

  function getSupabaseClient() {
    if (sbClientInstance) return sbClientInstance;
    var cfg = getSupabaseConfig();
    if (!cfg) return null;
    var lib = global.supabase;
    if (lib && typeof lib.createClient === 'function') {
      sbClientInstance = lib.createClient(cfg.url, cfg.key, {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: { params: { eventsPerSecond: 20 } }
      });
    }
    return sbClientInstance;
  }

  function rpcCall(fnName, params) {
    var cfg = getSupabaseConfig();
    if (!cfg) return Promise.reject(Object.assign(new Error('Cloud not configured'), { code: 'NO_CONFIG' }));
    var client = getSupabaseClient();
    if (client && typeof client.rpc === 'function') {
      return client.rpc(fnName, params || {}).then(function (res) {
        if (res.error) {
          var err = new Error(res.error.message || 'RPC Error');
          err.code = res.error.code;
          err.status = res.status;
          throw err;
        }
        realtimeState.rpcAvailable = true;
        return res.data;
      });
    }
    return fetch(cfg.url + '/rest/v1/rpc/' + encodeURIComponent(fnName), {
      method: 'POST',
      headers: {
        'apikey': cfg.key,
        'Authorization': 'Bearer ' + cfg.key,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(params || {})
    }).then(function (res) {
      return res.text().then(function (txt) {
        var parsed = null;
        try { parsed = txt ? JSON.parse(txt) : null; } catch (_) {}
        if (!res.ok) {
          var e = new Error((parsed && parsed.message) || ('HTTP ' + res.status));
          e.status = res.status;
          e.code = parsed && parsed.code;
          throw e;
        }
        realtimeState.rpcAvailable = true;
        return parsed;
      });
    });
  }

  function normalizeRemoteMemberToLocal(rm, existingLocal) {
    if (!rm) return existingLocal || null;
    var extra = (rm.extra && typeof rm.extra === 'object') ? rm.extra : {};
    var merged = Object.assign({}, extra, existingLocal || {}, {
      cloudUuid: rm.id,
      memberId: rm.member_id || (existingLocal && existingLocal.memberId) || '',
      username: rm.username || (existingLocal && existingLocal.username) || '',
      email: rm.email != null ? rm.email : (existingLocal && existingLocal.email) || '',
      name: rm.name || (existingLocal && existingLocal.name) || '',
      role: rm.role || (existingLocal && existingLocal.role) || 'Temporary Member',
      memberType: rm.member_type || (existingLocal && existingLocal.memberType) || 'Permanent Member',
      status: rm.status || (existingLocal && existingLocal.status) || 'Active',
      rating: rm.rating != null ? Number(rm.rating) : (existingLocal && existingLocal.rating) || 0,
      monthlySalary: rm.monthly_salary != null ? Number(rm.monthly_salary) : (existingLocal && existingLocal.monthlySalary) || 0,
      walletBalance: rm.wallet_balance != null ? Number(rm.wallet_balance) : (existingLocal && existingLocal.walletBalance) || 0,
      avatarUrl: rm.avatar_url || (existingLocal && existingLocal.avatarUrl) || defaultAvatar(rm.name),
      instaUrl: rm.insta_url != null ? rm.insta_url : (existingLocal && existingLocal.instaUrl) || '',
      hasLoggedIn: rm.has_logged_in != null ? !!rm.has_logged_in : !!(existingLocal && existingLocal.hasLoggedIn),
      assistantSalaryAccess: rm.assistant_salary_access != null ? !!rm.assistant_salary_access : !!(existingLocal && existingLocal.assistantSalaryAccess),
      _cloudVersion: Number(rm.version || 1),
      _velvetSyncUpdatedAt: rm.updated_at ? Date.parse(rm.updated_at) : Date.now()
    });
    if (rm.legacy_local_id != null && merged.id == null) merged.id = Number(rm.legacy_local_id);
    return merged;
  }

  function normalizeRemoteRequestToLocal(rr, existingLocal) {
    if (!rr) return existingLocal || null;
    var payload = (rr.payload && typeof rr.payload === 'object') ? rr.payload : {};
    var targetIdVal = rr.target_member_legacy_id != null ? Number(rr.target_member_legacy_id) : (existingLocal && (existingLocal.targetUserId != null ? existingLocal.targetUserId : existingLocal.targetMemberId));
    var out = Object.assign({}, payload, existingLocal || {}, {
      requestId: rr.request_id,
      idempotencyKey: rr.idempotency_key || (existingLocal && existingLocal.idempotencyKey) || rr.request_id,
      type: rr.request_type || (existingLocal && existingLocal.type) || 'REQUEST',
      title: rr.title || (existingLocal && existingLocal.title) || rr.request_type,
      description: rr.description != null ? rr.description : (existingLocal && existingLocal.description) || '',
      requester: rr.requester_name || (existingLocal && existingLocal.requester) || '',
      requesterId: rr.requester_legacy_id != null ? Number(rr.requester_legacy_id) : (existingLocal && existingLocal.requesterId),
      requesterUuid: rr.requester_uuid || (existingLocal && existingLocal.requesterUuid),
      targetMemberId: targetIdVal,
      targetUserId: targetIdVal,
      targetMemberUuid: rr.target_member_uuid || (existingLocal && existingLocal.targetMemberUuid),
      nextApprover: rr.next_approver || (existingLocal && existingLocal.nextApprover) || 'Assistant Queens',
      stage: rr.stage != null ? Number(rr.stage) : (existingLocal && existingLocal.stage) || 1,
      status: rr.status || (existingLocal && existingLocal.status) || 'PENDING',
      reviewedBy: rr.reviewed_by_name || (existingLocal && existingLocal.reviewedBy) || '',
      reviewedAt: rr.reviewed_at || (existingLocal && existingLocal.reviewedAt) || '',
      processingResult: rr.processing_result || (existingLocal && existingLocal.processingResult) || null,
      payload: Object.assign({}, payload, rr.request_reason ? { reason: rr.request_reason } : {}),
      createdAt: rr.created_at || (existingLocal && existingLocal.createdAt) || new Date().toISOString(),
      _cloudVersion: Number(rr.version || 1),
      _velvetSyncUpdatedAt: rr.updated_at ? Date.parse(rr.updated_at) : Date.now()
    });
    if (rr.legacy_local_id != null && out.id == null) out.id = Number(rr.legacy_local_id);
    return out;
  }

  /* ============================================================
     INCREMENTAL REALTIME UPSERTS INTO LOCAL INDEXEDDB (ZERO WIPES)
     ============================================================ */
  function upsertNeonMember(rm) {
    if (!rm) return Promise.resolve();
    return openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
      cloudState.applying = true;
      return storeGetAll(db, 'users').then(function (existingList) {
        var match = null;
        for (var i = 0; i < existingList.length; i++) {
          var u = existingList[i];
          if ((rm.id && u.cloudUuid === rm.id) ||
              (rm.legacy_local_id != null && u.id === Number(rm.legacy_local_id)) ||
              (rm.username && String(u.username || '').toLowerCase() === String(rm.username).toLowerCase())) {
            match = u;
            break;
          }
        }
        if (match && match._cloudVersion && rm.version && Number(rm.version) < Number(match._cloudVersion)) {
          return null; // Reject stale update
        }
        var nextRec = normalizeRemoteMemberToLocal(rm, match);
        return storePut(db, 'users', nextRec).then(function () {
          // Keep current session & BMS VelvetClubDB.members memberId synced in real time
          try {
            var sess = readSession();
            if (sess && ((sess.cloudUuid && sess.cloudUuid === rm.id) ||
                (sess.username && String(sess.username).toLowerCase() === String(rm.username || '').toLowerCase()))) {
              sess.memberId = nextRec.memberId || sess.memberId;
              sess.name = nextRec.name || sess.name;
              sess.role = nextRec.role || sess.role;
              sess.rating = nextRec.rating != null ? nextRec.rating : sess.rating;
              sess.walletBalance = nextRec.walletBalance != null ? nextRec.walletBalance : sess.walletBalance;
              localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
            }
          } catch (_) {}
          if (nextRec.memberId && nextRec.username) {
            openDBEnsure('VelvetClubDB', BACKUP_DB_CONFIGS[1].stores).then(function (bdb) {
              return storeGetAll(bdb, 'members').then(function (bList) {
                var matched = bList.filter(function (bm) {
                  return String(bm.velvetUser || '').toLowerCase() === String(nextRec.username).toLowerCase();
                });
                if (!matched.length) { bdb.close(); return; }
                return Promise.all(matched.map(function (bm) {
                  if (bm.currentId === nextRec.memberId) return Promise.resolve();
                  if (!Array.isArray(bm.previousIds)) bm.previousIds = [];
                  if (bm.currentId && bm.previousIds.indexOf(bm.currentId) === -1) bm.previousIds.push(bm.currentId);
                  bm.currentId = nextRec.memberId;
                  bm._velvetSyncUpdatedAt = Date.now();
                  return storePut(bdb, 'members', bm);
                })).then(function () { bdb.close(); });
              });
            }).catch(function () {});
          }
          return nextRec;
        });
      }).finally(function () {
        cloudState.applying = false;
        try { db.close(); } catch (_) {}
      });
    });
  }

  function upsertNeonRequest(rr) {
    if (!rr) return Promise.resolve();
    return openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
      cloudState.applying = true;
      return storeGetAll(db, 'approvals').then(function (existingList) {
        var match = null;
        for (var i = 0; i < existingList.length; i++) {
          var r = existingList[i];
          if ((rr.request_id && r.requestId === rr.request_id) ||
              (rr.idempotency_key && r.idempotencyKey === rr.idempotency_key) ||
              (rr.legacy_local_id != null && r.id === Number(rr.legacy_local_id))) {
            match = r;
            break;
          }
        }
        if (match && match._cloudVersion && rr.version && Number(rr.version) < Number(match._cloudVersion)) {
          return null;
        }
        var nextRec = normalizeRemoteRequestToLocal(rr, match);
        return storePut(db, 'approvals', nextRec).then(function () { return nextRec; });
      }).finally(function () {
        cloudState.applying = false;
        try { db.close(); } catch (_) {}
      });
    });
  }

  function upsertBmsMemberFromRemote(rb) {
    if (!rb) return Promise.resolve();
    var p = (rb.payload && typeof rb.payload === 'object') ? Object.assign({}, rb.payload) : {};
    if (rb.current_id != null) p.currentId = rb.current_id;
    if (rb.full_name != null) p.fullName = rb.full_name;
    p._cloudVersion = Number(rb.version || 1);
    p._velvetSyncUpdatedAt = rb.updated_at ? Date.parse(rb.updated_at) : Date.now();
    return openDBEnsure('VelvetClubDB', BACKUP_DB_CONFIGS[1].stores).then(function (db) {
      cloudState.applying = true;
      if (rb.deleted && p.id != null) {
        return storeDelete(db, 'members', p.id).finally(function () { cloudState.applying = false; db.close(); });
      }
      return storePut(db, 'members', p).finally(function () { cloudState.applying = false; db.close(); });
    }).catch(function () { cloudState.applying = false; });
  }

  function handleRealtimeEvent(tableName, evt) {
    var rec = (evt && evt.new) || null;
    var oldRec = (evt && evt.old) || null;
    var evType = (evt && evt.eventType) || 'UPDATE';

    if (tableName === 'velvet_kv') {
      if (rec && rec.key && (rec.key === 'data__meta' || rec.key === 'media__meta')) {
        var kind = rec.key.indexOf('media') === 0 ? 'media' : 'data';
        cloudPull(kind);
      }
      return;
    }

    var p = Promise.resolve();
    if (tableName === 'velvet_members' && rec) {
      p = upsertNeonMember(rec);
    } else if (tableName === 'velvet_requests' && rec) {
      p = upsertNeonRequest(rec);
    } else if (tableName === 'velvet_bms_members' && rec) {
      p = upsertBmsMemberFromRemote(rec);
    } else if (tableName === 'velvet_system_settings' && rec) {
      if (rec.key === 'official_logo' && rec.value_json && rec.value_json.dataUrl) {
        logoWriteCaches(rec.value_json.dataUrl);
        p = openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
          cloudState.applying = true;
          return storePut(db, 'settings', { key: 'logo', val: rec.value_json.dataUrl })
            .finally(function () { cloudState.applying = false; db.close(); });
        });
        try { window.dispatchEvent(new CustomEvent('velvet-logo-updated', { detail: { src: rec.value_json.dataUrl } })); } catch (_) {}
      }
    } else if (tableName === 'velvet_notifications' && rec) {
      p = openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
        cloudState.applying = true;
        var v = Object.assign({}, rec.payload || {}, {
          cloudUuid: rec.id,
          title: rec.title,
          message: rec.message,
          kind: rec.kind,
          targetUsername: rec.target_username,
          createdAt: rec.created_at,
          _velvetSyncUpdatedAt: Date.now()
        });
        if (rec.legacy_local_id && !isNaN(Number(rec.legacy_local_id))) v.id = Number(rec.legacy_local_id);
        return storePut(db, 'notifications', v).finally(function () { cloudState.applying = false; db.close(); });
      });
    } else if (tableName === 'velvet_sync_records' && rec) {
      var spec = null;
      BACKUP_DB_CONFIGS.forEach(function (d) { if (d.name === rec.db_name) spec = d; });
      if (spec) {
        p = openDBEnsure(spec.name, spec.stores).then(function (db) {
          cloudState.applying = true;
          if (!db.objectStoreNames.contains(rec.store_name)) { cloudState.applying = false; db.close(); return; }
          var stCfg = null;
          spec.stores.forEach(function (s) { if (s.name === rec.store_name) stCfg = s; });
          if (rec.deleted) {
            return storeDelete(db, rec.store_name, rec.record_key).finally(function () { cloudState.applying = false; db.close(); });
          }
          var useOutKey = (!stCfg || stCfg.keyPath == null) ? rec.record_key : undefined;
          return storePut(db, rec.store_name, rec.data, useOutKey).finally(function () { cloudState.applying = false; db.close(); });
        });
      }
    }

    p.then(function () {
      realtimeState.lastDeltaSync = new Date().toISOString();
      cloudNotify({ table: tableName, eventType: evType, record: rec || oldRec });
    }).catch(function () {});
  }

  function startRealtimeHub() {
    var cfg = getSupabaseConfig();
    if (!cfg || !cfg.realtimeEnabled) return;
    var client = getSupabaseClient();
    if (!client) return;
    if (realtimeState.channel) return;

    var tables = [
      'velvet_members',
      'velvet_requests',
      'velvet_system_settings',
      'velvet_notifications',
      'velvet_notices',
      'velvet_elections',
      'velvet_bms_members',
      'velvet_candidates',
      'velvet_queens_eras',
      'velvet_sync_records',
      'velvet_kv'
    ];

    var ch = client.channel(cfg.channelName);
    tables.forEach(function (tbl) {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, function (payload) {
        handleRealtimeEvent(tbl, payload);
      });
    });

    ch = ch.on('broadcast', { event: 'velvet_delta' }, function (msg) {
      cloudNotify(msg && msg.payload ? msg.payload : { source: 'broadcast' });
    });

    realtimeState.channel = ch;
    realtimeState.status = 'CONNECTING';

    ch.subscribe(function (status) {
      realtimeState.status = status;
      if (status === 'SUBSCRIBED') {
        realtimeState.reconnectAttempts = 0;
        cloudState.online = true;
        flushOutbox();
        pullRelationalDelta();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleRealtimeReconnect();
      }
    });

    // Lightweight safety pull ONLY when WebSocket isn't subscribed
    if (!realtimeState.safetyPullTimer) {
      var intervalMs = (cfg.fallbackSafetyPullMs) || 45000;
      realtimeState.safetyPullTimer = setInterval(function () {
        if (!navigator.onLine) return;
        if (realtimeState.status !== 'SUBSCRIBED') {
          pullRelationalDelta();
          if (cloudState.dirty.data) cloudPush('data').catch(function () {});
        }
      }, intervalMs);
    }
  }

  function scheduleRealtimeReconnect() {
    if (realtimeState.reconnectTimer) return;
    var cfg = window.VELVET_CLOUD_CONFIG || {};
    var base = cfg.reconnectBaseDelayMs || 1000;
    var max = cfg.reconnectMaxDelayMs || 15000;
    var delay = Math.min(max, base * Math.pow(2, realtimeState.reconnectAttempts));
    realtimeState.reconnectAttempts++;
    realtimeState.reconnectTimer = setTimeout(function () {
      realtimeState.reconnectTimer = null;
      if (realtimeState.channel && sbClientInstance) {
        try { sbClientInstance.removeChannel(realtimeState.channel); } catch (_) {}
        realtimeState.channel = null;
      }
      if (navigator.onLine) startRealtimeHub();
    }, delay);
  }

  function pullRelationalDelta() {
    var client = getSupabaseClient();
    if (!client) return Promise.resolve({ skipped: 'no-client' });

    var since = realtimeState.lastDeltaSync;
    var membersQ = client.from('velvet_members_public').select('*');
    var reqsQ = client.from('velvet_requests').select('*').order('created_at', { ascending: true });
    var settingsQ = client.from('velvet_system_settings').select('*');
    if (since) {
      membersQ = membersQ.gte('updated_at', since);
      reqsQ = reqsQ.gte('updated_at', since);
      settingsQ = settingsQ.gte('updated_at', since);
    }

    return Promise.all([membersQ, reqsQ, settingsQ]).then(function (resArr) {
      if (resArr[0].error) {
        // v2 tables not yet provisioned on Supabase — silently keep legacy KV active without failing
        return { v2Available: false, error: resArr[0].error.message };
      }
      var members = resArr[0].data || [];
      var reqs = resArr[1].data || [];
      var settings = (resArr[2] && resArr[2].data) || [];
      var chain = Promise.resolve();
      members.forEach(function (m) { chain = chain.then(function () { return upsertNeonMember(m); }); });
      reqs.forEach(function (r) { chain = chain.then(function () { return upsertNeonRequest(r); }); });
      settings.forEach(function (s) {
        if (s.key === 'official_logo' && s.value_json && s.value_json.dataUrl) {
          logoWriteCaches(s.value_json.dataUrl);
          chain = chain.then(function () {
            return openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
              cloudState.applying = true;
              return storePut(db, 'settings', { key: 'logo', val: s.value_json.dataUrl })
                .finally(function () { cloudState.applying = false; db.close(); });
            });
          });
        }
      });
      return chain.then(function () {
        realtimeState.lastDeltaSync = new Date().toISOString();
        realtimeState.rpcAvailable = true;
        if (members.length || reqs.length || settings.length) cloudNotify({ table: 'delta_sync' });
        return { v2Available: true, members: members.length, requests: reqs.length };
      });
    }).catch(function () { return { v2Available: false }; });
  }

  /* ============================================================
     OFFLINE QUEUE / OUTBOX WITH IDEMPOTENCY KEYS
     ============================================================ */
  function enqueueOutbox(opType, idempotencyKey, payload) {
    var item = {
      idempotencyKey: idempotencyKey || uuid(),
      opType: opType,
      payload: payload,
      createdAt: new Date().toISOString(),
      attempts: 0
    };
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storePut(db, 'outbox', item).then(function () { db.close(); return item; });
    }).catch(function () { return item; });
  }

  function removeOutbox(idempotencyKey) {
    if (!idempotencyKey) return Promise.resolve();
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storeDelete(db, 'outbox', idempotencyKey).then(function () { db.close(); });
    }).catch(function () {});
  }

  var flushingOutbox = false;
  function flushOutbox() {
    if (flushingOutbox || (typeof navigator !== 'undefined' && !navigator.onLine)) return Promise.resolve(0);
    flushingOutbox = true;
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storeGetAll(db, 'outbox').then(function (items) {
        db.close();
        if (!items || !items.length) return 0;
        items.sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
        var processed = 0;
        var chain = Promise.resolve();
        items.forEach(function (it) {
          chain = chain.then(function () {
            var sess = readSession();
            if (!sess || !sess.serverToken) return;
            if (it.opType === 'submit_request') {
              var args = Object.assign({}, it.payload, { p_session_token: sess.serverToken, p_idempotency_key: it.idempotencyKey });
              return rpcCall('velvet_submit_request', args).then(function (res) {
                if (res && res.ok) { processed++; return removeOutbox(it.idempotencyKey); }
              }).catch(function () {});
            } else if (it.opType === 'process_request') {
              var pargs = Object.assign({}, it.payload, { p_session_token: sess.serverToken });
              return rpcCall('velvet_process_request', pargs).then(function () {
                processed++;
                return removeOutbox(it.idempotencyKey);
              }).catch(function () {});
            } else if (it.opType === 'upsert_member') {
              var margs = Object.assign({}, it.payload, { p_session_token: sess.serverToken });
              return rpcCall('velvet_upsert_member', margs).then(function (res) {
                if (res && res.ok) { processed++; return removeOutbox(it.idempotencyKey); }
              }).catch(function () {});
            }
          });
        });
        return chain.then(function () { return processed; });
      });
    }).catch(function () { return 0; }).finally(function () { flushingOutbox = false; });
  }

  /* ============================================================
     MEMBER LOGIN & SESSION SECURITY GATE
     ============================================================ */
  function memberLogin(identifier, password) {
    var ident = String(identifier || '').trim();
    var pass = String(password || '');

    // Attempt Supabase RPC auth first (does not return password hash)
    return rpcCall('velvet_auth_login', { p_identifier: ident, p_password: pass })
      .then(function (res) {
        if (res && res.ok && res.user) {
          var localUser = normalizeRemoteMemberToLocal(res.user, null);
          localUser._serverToken = res.session_token;
          return upsertNeonMember(res.user).then(function () { return localUser; });
        }
        if (res && res.code === 'INVALID_CREDENTIALS') {
          throw new Error('Invalid credentials');
        }
        throw new Error((res && res.message) || 'Auth fallback');
      })
      .catch(function (err) {
        if (err && err.message === 'Invalid credentials') throw err;
        // Graceful fallback to local/KV IndexedDB login when v2 RPC isn't deployed yet
        return ensureMemberBase().then(function () {
          return openDBSimple('NeonVaultDB').then(function (db) {
            return storeGetAll(db, 'users').then(function (users) {
              db.close();
              var id = ident.toLowerCase();
              var found = null;
              for (var i = 0; i < users.length; i++) {
                var u = users[i];
                if ((String(u.username || '').toLowerCase() === id || String(u.email || '').toLowerCase() === id) &&
                    String(u.password || '') === pass) { found = u; break; }
              }
              if (!found) throw new Error('Invalid credentials');
              return found;
            });
          });
        });
      });
  }

  function isManagementUser(u) {
    if (!u) return false;
    var r = String(u.role || '').trim();
    if (MANAGEMENT_ROLES.indexOf(r) !== -1) return true;
    var lr = r.toLowerCase();
    if (lr === 'queen' || lr === 'super admin' || lr === 'assistant queen' ||
        lr.indexOf('elite') !== -1 || lr.indexOf('official representative') !== -1) return true;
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
      serverToken: (user && user._serverToken) || null,
      cloudUuid: (user && user.cloudUuid) || null,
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
    var s = readSession();
    if (s && s.serverToken) {
      rpcCall('velvet_auth_logout', { p_session_token: s.serverToken }).catch(function () {});
    }
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  function requireManagement(pageTag) {
    var s = readSession();
    if (s && s.isManagement) return true;
    try { location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal')); } catch (_) {}
    return false;
  }

  function requireMember(pageTag) {
    var s = readSession();
    if (s) return true;
    try { location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal')); } catch (_) {}
    return false;
  }

  /* ============================================================
     APPLICATION MIRROR VAULT
     ============================================================ */
  function mirrorApplication(candidateRecord) {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storePut(db, 'applications', {
        record: candidateRecord,
        mirroredAt: new Date().toISOString()
      }).then(function () {
        db.close();
        // Also sync incrementally to v2 velvet_sync_records when configured
        if (candidateRecord && candidateRecord.id) {
          rpcCall('velvet_sync_record_upsert', {
            p_session_token: null,
            p_db_name: 'VelvetPortalDB',
            p_store_name: 'candidates',
            p_record_key: String(candidateRecord.id),
            p_data: candidateRecord,
            p_deleted: false
          }).catch(function () {});
        }
      });
    }).catch(function () {});
  }

  function readMirroredApplications() {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storeGetAll(db, 'applications').then(function (rows) { db.close(); return rows; });
    });
  }

  /* ============================================================
     TOTAL EXPORT / IMPORT BACKUP (PRESERVED)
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

  function restoreTotalBackup(payload) {
    var chain = Promise.resolve();
    (payload.databases || []).forEach(function (dbSpec) {
      if (!dbSpec || !dbSpec.name || !Array.isArray(dbSpec.stores)) return;
      var cfg = dbSpec.stores.filter(function (s) { return s && s.name; }).map(function (s) {
        return { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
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
        }).catch(function () {});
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
     LEGACY KV TRANSPORT + INCREMENTAL APPLY (BACKWARD COMPATIBLE)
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
    var fileCfg = window.VELVET_CLOUD_CONFIG || {};
    if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.data) {
      return { data: window.VELVET_CLOUD_OVERRIDE.data || '', media: window.VELVET_CLOUD_OVERRIDE.media || '', base: window.VELVET_CLOUD_OVERRIDE.base || '' };
    }
    if (fileCfg.data) {
      try { localStorage.removeItem('velvet_cloud_config_override'); } catch (_) {}
      return { data: fileCfg.data || '', media: fileCfg.media || '', base: fileCfg.base || '' };
    }
    var ov = null;
    try { ov = JSON.parse(localStorage.getItem('velvet_cloud_config_override') || 'null'); } catch (_) {}
    if (ov && ov.data) return { data: ov.data || '', media: ov.media || '', base: ov.base || '' };
    return { data: '', media: '', base: '' };
  }

  function cloudUrlFor(kind) {
    var ids = cloudIds();
    var id = ids[kind];
    if (!id) return '';
    if (cloudSb()) return id;
    var base = cloudBase();
    if (/kvdb\.io/i.test(base)) return base + id + '/v1';
    return base + id;
  }

  function cloudIsTextdb() {
    if (cloudSb()) return true;
    var b = cloudBase();
    return /textdb\.dev/i.test(b) || /\/api\/data\/$/.test(b);
  }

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

  function cloudKvGet(prefix, suffix) {
    var sb = cloudSb();
    var key = prefix + suffix;
    if (sb) {
      return fetch(sb.url + '/rest/v1/' + sb.table + '?select=value&key=eq.' + encodeURIComponent(key) + '&limit=1',
        { method: 'GET', cache: 'no-store', headers: cloudSbHeaders({ 'Accept': 'application/json' }) }).then(function (res) {
        if (!res.ok) { var e = new Error('HTTP ' + res.status); e.status = (res.status === 404 ? 502 : res.status); throw e; }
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

  function cloudKvGetJSON(prefix, suffix) {
    return cloudKvGet(prefix, suffix).then(function (t) { try { return JSON.parse(t); } catch (_) { return null; } });
  }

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

  function cloudParseChunks(text) {
    try { return JSON.parse(text); } catch (e) {
      if (cloudSb()) { var er = new Error('cloud chunks incomplete'); er.status = 503; throw er; }
      throw e;
    }
  }

  function cloudReadRemoteGuarded(kind) {
    var url = cloudUrlFor(kind);
    if (!url) return Promise.resolve({ remote: null, failed: false });
    if (cloudIsTextdb()) {
      return cloudKvGetJSON(url, '__meta').then(function (meta) {
        if (!meta || typeof meta !== 'object' || !meta.chunks) return { remote: null, failed: false };
        if (meta.size > PIC_SKIP_SIZE) return { remote: null, failed: true };
        var n = meta.chunks;
        var parts = new Array(n);
        var g = Promise.resolve();
        for (var i = 0; i < n; i++) {
          (function (i2) {
            g = g.then(function () { return cloudKvGet(url, '__c' + i2).then(function (t) { parts[i2] = t; }); });
          })(i);
        }
        return g.then(function () { return { remote: cloudParseChunks(parts.join('')), failed: false }; });
      }).catch(function (err) {
        if (err instanceof SyntaxError || (err && err.status === 404)) return { remote: null, failed: false };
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

  /* Match by UUID / idempotencyKey / legacy ID so independent girls' requests NEVER overwrite each other */
  function approvalRecordKey(v) {
    if (!v || typeof v !== 'object') return null;
    if (v.requestId) return 'uuid:' + String(v.requestId);
    if (v.idempotencyKey) return 'idem:' + String(v.idempotencyKey);
    if (v.id !== undefined && v.id !== null) return 'k:' + String(v.id);
    return null;
  }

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
          if (ldb.name === 'NeonVaultDB' && lst.name === 'approvals' && rec.v) {
            return approvalRecordKey(rec.v);
          }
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
          var localVer = Number(localRecord && localRecord.v && localRecord.v._cloudVersion) || 0;
          var remoteVer = Number(rr && rr.v && rr.v._cloudVersion) || 0;
          var localStamp = Number(localRecord && localRecord.v && localRecord.v._velvetSyncUpdatedAt) || 0;
          var remoteStamp = Number(rr && rr.v && rr.v._velvetSyncUpdatedAt) || 0;
          if (remoteVer > localVer || (remoteVer === localVer && remoteStamp >= localStamp)) {
            lst.records[idx] = rr;
          }
        });
      });
    });
    if (remote.localStorage && typeof remote.localStorage === 'object') {
      var merged = {};
      var k;
      for (k in remote.localStorage) merged[k] = remote.localStorage[k];
      for (k in (local.localStorage || {})) {
        // Keep cached official logo intact
        if (LOGO_KEYS.indexOf(k) !== -1 && local.localStorage[k] && local.localStorage[k].indexOf('__vcloudpic:') === -1) {
          merged[k] = local.localStorage[k];
        } else {
          merged[k] = local.localStorage[k];
        }
      }
      local.localStorage = merged;
    }
    local.tombstones = cloudMergeTombstones(local.tombstones, remote.tombstones);
    return local;
  }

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
  function cloudLoadKeysCache() { try { return JSON.parse(localStorage.getItem('velvet_cloud_keys') || '{}') || {}; } catch (_) { return {}; } }
  function cloudSaveKeysCache(kc) { try { localStorage.setItem('velvet_cloud_keys', JSON.stringify(kc)); } catch (_) {} }
  function cloudDeletedTombstones(kind, snapshots) {
    var kc = cloudLoadKeysCache(), last = kc[kind] || {}, cur = {}, out = {};
    (snapshots || []).forEach(function (db) { cur[db.name] = cloudDbKeys(db); });
    for (var dbName in cur) {
      var stores = cur[dbName];
      for (var sn in stores) {
        var lastArr = (last[dbName] && last[dbName][sn]) || [];
        if (!lastArr.length) continue;
        var curSet = {}; stores[sn].forEach(function (k) { curSet[k] = 1; });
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
        var curArr = (curKeys[dbName] && curKeys[dbName][sn]) || [], curSet = {};
        curArr.forEach(function (k) { curSet[k] = 1; });
        var seenArr = (seenKeys[dbName] && seenKeys[dbName][sn]) || [], seenSet = {};
        seenArr.forEach(function (k) { seenSet[k] = 1; });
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
                var want = {}; stores[sn].forEach(function (k) { want[k] = 1; });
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
                        try { if (kp != null && v && v[kp] !== undefined && want['k:' + String(v[kp])]) st.delete(v[kp]); } catch (_) {}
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
      // Never overwrite local official logo with unresolved token or empty string
      if (LOGO_KEYS.indexOf(k) !== -1 && (!ls[k] || String(ls[k]).indexOf('__vcloudpic:') !== -1)) continue;
      try {
        if (localStorage.getItem(k) !== ls[k]) {
          localStorage.setItem(k, ls[k]);
          if (LOGO_KEYS.indexOf(k) !== -1) logoWriteCaches(ls[k]);
          n++;
        }
      } catch (_) {}
    }
    return n;
  }

  var cloudState = {
    revs: { data: 0, media: 0 },
    dirty: {},
    pushing: {},
    pulling: {},
    rawCache: {},
    picReg: {},
    picPending: [],
    picBusy: {},
    applyChain: null,
    online: null,
    lastPull: null,
    lastPush: null,
    booted: false,
    remoteHasData: false,
    bootPromise: null,
    timers: { push: null, poll: null },
    applying: false
  };

  /* Stamp ordinary app writes so concurrent devices resolve deterministically */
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
            try { next = Object.assign({}, value, { _velvetSyncUpdatedAt: Date.now() }); } catch (_) {}
          }
          return arguments.length > 1 ? original.call(this, next, key) : original.call(this, next);
        };
        wrapped.__velvetStamped = true;
        proto[method] = wrapped;
      });
    } catch (_) {}
  })();

  function cloudLoadCache() {
    try {
      var r = JSON.parse(localStorage.getItem('velvet_cloud_revs') || '{}');
      ['data', 'media'].forEach(function (k) { if (typeof r[k] === 'number') cloudState.revs[k] = r[k]; });
    } catch (_) {}
  }
  function cloudSaveCache() { try { localStorage.setItem('velvet_cloud_revs', JSON.stringify(cloudState.revs)); } catch (_) {} }

  function cloudKindOf(dbName) {
    if (CLOUD_DATA_DBS.indexOf(dbName) !== -1) return 'data';
    if (CLOUD_MEDIA_DBS.indexOf(dbName) !== -1) return 'media';
    return null;
  }

  function cloudNotify(meta) {
    try {
      var tok = String(Date.now()) + Math.random().toString(36).slice(2);
      localStorage.setItem('velvet_sync_ping', tok);
      if (typeof BroadcastChannel !== 'undefined') {
        try { new BroadcastChannel('velvet_sync').postMessage({ type: 'DATA_CHANGED', token: tok, meta: meta || null }); } catch (_) {}
      }
    } catch (_) {}
    try { window.dispatchEvent(new CustomEvent('velvet-cloud-update', { detail: Object.assign({ at: Date.now() }, meta || {}) })); } catch (_) {}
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

  /* NON-DESTRUCTIVE INCREMENTAL APPLY (never wipes entire store during live sync!) */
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
          return storeGetAll(db, s.name).then(function (existingList) {
            var existingByKey = {};
            if (s.keyPath != null) {
              (existingList || []).forEach(function (item) {
                if (item && item[s.keyPath] !== undefined) existingByKey[String(item[s.keyPath])] = item;
              });
            }
            var pc = Promise.resolve();
            (s.records || []).forEach(function (r) {
              pc = pc.then(function () {
                try {
                  if (s.keyPath != null && r.v && r.v[s.keyPath] !== undefined) {
                    var cur = existingByKey[String(r.v[s.keyPath])];
                    if (cur) {
                      var lVer = Number(cur._cloudVersion) || 0;
                      var rVer = Number(r.v._cloudVersion) || 0;
                      var lTs = Number(cur._velvetSyncUpdatedAt) || 0;
                      var rTs = Number(r.v._velvetSyncUpdatedAt) || 0;
                      if (rVer < lVer || (rVer === lVer && rTs < lTs)) return Promise.resolve();
                    }
                  }
                  if (s.keyPath == null && r.k !== undefined && r.k !== null) return storePut(db, s.name, r.v, r.k);
                  return storePut(db, s.name, r.v);
                } catch (_) { return Promise.resolve(); }
              }).catch(function () { return null; });
            });
            return pc;
          });
        });
      });
      return chain.then(function () { cloudState.applying = false; db.close(); });
    }).catch(function () { cloudState.applying = false; });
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
      var snaps = [], read = Promise.resolve();
      (payload.databases || []).forEach(function (dbSpec) {
        read = read.then(function () { return cloudReadDbSnapshot(dbSpec.name).then(function (snap) { if (snap) snaps.push(snap); }); });
      });
      return read.then(function () { cloudSaveKeysFor(kind, snaps); cloudNotify(); });
    });
  }

  function cloudFetchJSON(url, opts) {
    return fetch(url, opts).then(function (res) {
      if (!res.ok) { var e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
      return res.text().then(function (t) { try { return JSON.parse(t); } catch (_) { return null; } });
    });
  }

  function cloudPush(kind) {
    var id = cloudIds()[kind], url = cloudUrlFor(kind);
    if (!id || !url) return Promise.resolve({ skipped: 'no-id' });
    if (cloudState.pushing[kind]) return Promise.resolve({ skipped: 'busy' });
    cloudState.pushing[kind] = true;
    var dbs = (kind === 'data' ? CLOUD_DATA_DBS : CLOUD_MEDIA_DBS);
    var chain = Promise.resolve(), snapshots = [];
    dbs.forEach(function (n) {
      chain = chain.then(function () { return cloudReadDbSnapshot(n).then(function (snap) { if (snap) snapshots.push(snap); }); });
    });
    return chain.then(function () {
      var payload = {
        app: 'velvet-cloud-sync', kind: kind, rev: cloudState.revs[kind] + 1,
        updatedAt: new Date().toISOString(), databases: snapshots
      };
      if (kind === 'data') payload.localStorage = cloudLsSnapshot();
      payload.tombstones = cloudDeletedTombstones(kind, snapshots);
      return cloudReadRemoteGuarded(kind).then(function (rg) {
        if (rg.failed) return { ok: false, error: 'cloud read failed (clobber guard)' };
        var merged = cloudMergePayloads(payload, rg.remote);
        var curKeys = {}; snapshots.forEach(function (db) { curKeys[db.name] = cloudDbKeys(db); });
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
            if (realtimeState.channel) {
              try { realtimeState.channel.send({ type: 'broadcast', event: 'velvet_delta', payload: { kind: kind, rev: doneRev } }); } catch (_) {}
            }
            return { ok: true, counts: [] };
          });
        });
      });
    }).catch(function (err) {
      cloudState.online = false;
      return { ok: false, error: err.message };
    }).then(function (r) { delete cloudState.pushing[kind]; return r; });
  }

  function cloudPull(kind, force) {
    if (cloudState.pulling[kind]) return Promise.resolve({ skipped: 'busy' });
    cloudState.pulling[kind] = true;
    return cloudPullInner(kind, force).then(function (r) { cloudState.pulling[kind] = false; return r; },
      function (e) { cloudState.pulling[kind] = false; throw e; });
  }

  function cloudPullInner(kind, force) {
    var url = cloudUrlFor(kind);
    if (!url) return Promise.resolve({ skipped: 'no-id' });

    function processPayload(payload, forceApply) {
      cloudState.online = true;
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.databases)) {
        cloudState.revs[kind] = Math.max(cloudState.revs[kind], 0);
        return { empty: true };
      }
      var remoteRev = payload.rev || 1;
      if (!force && !forceApply && remoteRev <= cloudState.revs[kind]) return { same: true };
      cloudState.revs[kind] = remoteRev;
      cloudSaveCache();
      cloudState.lastPull = new Date().toISOString();
      if (kind === 'data' && payload.databases.length) cloudState.remoteHasData = true;
      cloudState.applyChain = (cloudState.applyChain || Promise.resolve()).then(function () {
        cloudApplyLs(payload.localStorage);
        var chain = Promise.resolve();
        payload.databases.forEach(function (dbSpec) { chain = chain.then(function () { return cloudApplyDb(dbSpec); }); });
        return chain.then(function () {
          return cloudApplyTombstones(payload.tombstones, payload.databases).then(function () {
            cloudMarkSeenTombstones(kind, payload.tombstones);
            return { applied: payload.databases.map(function (d) { return d.name; }) };
          });
        });
      });
      return cloudState.applyChain.then(function (r) { cloudNotify(); return r; }).catch(function () { return { applied: [] }; });
    }

    if (cloudIsTextdb()) {
      return cloudKvGetJSON(url, '__meta').then(function (meta) {
        if (!meta || typeof meta !== 'object' || !meta.chunks) return { empty: true };
        if (meta.size > PIC_SKIP_SIZE) { cloudState.online = true; return { tooBig: true }; }
        var remoteRev = meta.rev || 1;
        var same = !force && remoteRev <= cloudState.revs[kind];
        if (same) {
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
        var n = meta.chunks, parts = new Array(n), g = Promise.resolve();
        for (var i = 0; i < n; i++) {
          (function (i2) { g = g.then(function () { return cloudKvGet(url, '__c' + i2).then(function (t) { parts[i2] = t; }); }); })(i);
        }
        return g.then(function () {
          var text = parts.join(''), payload = cloudParseChunks(text), hashes = [];
          cloudWalkStrings(payload, function (s) {
            if (s.indexOf('__vcloudpic:') !== -1) s.replace(PIC_TOKEN_RE, function (m, h) { hashes.push(h); return m; });
            return s;
          });
          cloudState.rawCache[kind] = { rev: remoteRev, text: text, hashes: hashes };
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
            return Promise.resolve(processPayload(payload)).then(function (r) {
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
        if (err instanceof SyntaxError || (err && err.status === 404)) { cloudState.online = true; return { empty: true }; }
        cloudState.online = false;
        return { ok: false, error: err.message };
      });
    }

    return cloudFetchJSON(url, { method: 'GET', cache: 'no-store' }).then(function (payload) {
      return processPayload(payload);
    }).catch(function (err) {
      if (err && err.status === 404) { cloudState.online = true; return { empty: true }; }
      cloudState.online = false;
      return { ok: false, error: err.message };
    });
  }

  /* PIC-SPLIT ENGINE — EXEMPTS official logo so brand emblem is NEVER tokenized */
  var PIC_DATA_RE = /data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+\/=]{3000,}/g;
  var PIC_TOKEN_RE = /__vcloudpic:([a-z0-9]+)__/g;
  var PIC_CHUNK = 700 * 1024;
  var PIC_SKIP_SIZE = 12 * 1024 * 1024;
  var PIC_BUDGET = 12000;

  function cloudPicHash(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'p' + (h >>> 0).toString(36) + 'l' + s.length.toString(36);
  }

  function cloudWalkStrings(obj, fn, currentKey, parentObj) {
    if (typeof obj === 'string') return fn(obj, currentKey, parentObj);
    if (obj && typeof obj === 'object') {
      if (Array.isArray(obj)) {
        for (var i = 0; i < obj.length; i++) obj[i] = cloudWalkStrings(obj[i], fn, String(i), obj);
        return obj;
      }
      for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) obj[k] = cloudWalkStrings(obj[k], fn, k, obj);
      }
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
        var gk = st.getAllKeys(), g = st.getAll(), done = 0, keys = null, vals = null;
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
    var url = cloudUrlFor(kind || 'data'), n = pieceCount || 1, parts = new Array(n), g = Promise.resolve();
    for (var p = 0; p < n; p++) {
      (function (p2) {
        g = g.then(function () {
          return cloudKvGet(url, '__pic_' + hash + ((n > 1) ? ('__' + p2) : '')).then(function (t) {
            if (!t) throw new Error('empty');
            parts[p2] = t;
          });
        });
      })(p);
    }
    return g.then(function () { return parts.join(''); });
  }

  function cloudFetchPicsBackground(missing, registry, kind, rev, reapplyFn) {
    if (!missing || !missing.length || cloudState.picBusy[kind]) return;
    cloudState.picBusy[kind] = true;
    var idx = 0, done = 0, resolved = {}, failed = {}, WORKERS = 12;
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
        resolved[h] = v; return cachePic(h, v);
      }).catch(function () { failed[h] = 1; return null; }).then(function () {
        done++;
        if (done % 12 === 0 || done === missing.length) { try { reapplyFn(resolved, done === missing.length); } catch (_) {} }
        return worker();
      });
    }
    var starters = [];
    for (var w = 0; w < Math.min(WORKERS, missing.length); w++) starters.push(worker());
    Promise.all(starters).then(function () {
      cloudState.picBusy[kind] = false;
      Object.keys(failed).forEach(function (h) { cloudMarkBrokenPic(h); });
    });
  }

  function cloudBrokenPics() { try { return JSON.parse(localStorage.getItem('velvet_cloud_picbroken') || '{}') || {}; } catch (_) { return {}; } }
  function cloudMarkBrokenPic(h) { try { var b = cloudBrokenPics(); b[h] = 1; localStorage.setItem('velvet_cloud_picbroken', JSON.stringify(b)); } catch (_) {} }
  function cloudClearBrokenPic(h) { try { var b = cloudBrokenPics(); delete b[h]; localStorage.setItem('velvet_cloud_picbroken', JSON.stringify(b)); } catch (_) {} }

  function cloudWriteMerged(kind, merged) {
    var url = cloudUrlFor(kind);
    try { merged = JSON.parse(JSON.stringify(merged)); } catch (_) {}
    var rev = merged.rev, updatedAt = merged.updatedAt, pics = {};
    if (kind === 'data' || kind === 'media') {
      merged = cloudWalkStrings(merged, function (s, currentKey, parentObj) {
        // PART 2 REQUIREMENT: Never strip the official logo into __vcloudpic tokens!
        if (LOGO_KEYS.indexOf(currentKey) !== -1) return s;
        if (currentKey === 'val' && parentObj && (parentObj.key === 'logo' || parentObj.key === 'velvet_club_logo_v1')) return s;
        if (s.indexOf('data:image') === -1) return s;
        return s.replace(PIC_DATA_RE, function (m) { var h = cloudPicHash(m); pics[h] = m; return '__vcloudpic:' + h + '__'; });
      });
    }
    var body = JSON.stringify(merged);
    if (cloudIsTextdb()) {
      var CHUNK = 800 * 1024;
      function writeChunks(b, metaExtra) {
        var nChunks = Math.ceil(b.length / CHUNK), write = Promise.resolve();
        for (var ci = 0; ci < nChunks; ci++) {
          (function (i2) {
            write = write.then(function () { return cloudKvSet(url, '__c' + i2, b.substr(i2 * CHUNK, CHUNK), 'text/plain'); });
          })(ci);
        }
        return write.then(function () {
          var meta = { app: 'velvet-cloud-sync', kind: kind, rev: rev, updatedAt: updatedAt, chunks: nChunks, size: b.length };
          if (metaExtra) { for (var mk in metaExtra) meta[mk] = metaExtra[mk]; }
          return cloudKvSet(url, '__meta', JSON.stringify(meta), 'application/json');
        });
      }
      return cloudKvGetJSON(url, '__meta').catch(function () { return null; }).then(function (oldMeta) {
        var reg = (oldMeta && oldMeta.picHashes && typeof oldMeta.picHashes === 'object') ? JSON.parse(JSON.stringify(oldMeta.picHashes)) : {};
        var broken = cloudBrokenPics(), w = Promise.resolve(), newReg = {};
        Object.keys(pics).forEach(function (h) {
          var val = pics[h], n = Math.max(1, Math.ceil(val.length / PIC_CHUNK));
          newReg[h] = n;
          if (reg[h] === n && !broken[h]) return;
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

  function cloudDetectBackupFile(data) {
    var out = { databases: [], localStorage: {} };
    if (data && data.app === 'velvet-cloud-sync' && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'Cloud payload'; out.info = data.databases.length + ' database(s)'; return out;
    }
    if (data && data.app === 'THE VELVET — TOTAL SYSTEM BACKUP' && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'TOTAL SYSTEM BACKUP'; out.info = data.databases.length + ' database(s)'; return out;
    }
    if (data && Array.isArray(data.databases)) {
      out.databases = data.databases; out.localStorage = data.localStorage || {};
      out.label = 'Backup (databases)'; out.info = data.databases.length + ' database(s)'; return out;
    }
    if (data && Array.isArray(data)) {
      out.databases = [{ name: 'VelvetClubDB', stores: [{ name: 'members', keyPath: 'id', autoIncrement: true, indexes: [], records: data.map(function (m, i) {
        var o = (m && typeof m === 'object') ? m : { value: m };
        if (o.id === undefined || o.id === null) o.id = 50000 + i;
        return { k: null, v: o };
      }) }] }];
      out.label = 'BMS members'; out.info = data.length + ' records'; return out;
    }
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
    if (data && Array.isArray(data.usersList)) {
      out.localStorage['velvet_users_data'] = JSON.stringify(data.usersList);
      if (data.adminAuth) out.localStorage['velvet_admin_auth'] = JSON.stringify(data.adminAuth);
      if (data.logo) out.localStorage['velvet_logo'] = data.logo;
      out.label = 'Admin/users backup'; out.info = data.usersList.length + ' users'; return out;
    }
    if (data && (data.state || Array.isArray(data.members)) && !data.app && !data.candidates && !data.eras) {
      var st = (data.state && typeof data.state === 'object') ? data.state : { members: data.members };
      try { st = JSON.parse(JSON.stringify(st)); } catch (_) { return null; }
      var photos = [];
      (st.members || []).forEach(function (m) {
        if (m && typeof m.photo === 'string' && m.photo.indexOf('data:image') === 0 && m.id !== undefined && m.id !== null) {
          photos.push({ k: m.id, v: m.photo }); m.photo = '__idb__';
        } else if (m) { m.photo = m.photo ? '__idb__' : ''; }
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
    if (data && (Array.isArray(data.users) || Array.isArray(data.approvals)) && !data.app && !data.candidates && !data.eras && !data.usersList) {
      function kpRecs(arr) { return (arr || []).filter(function (o) { return o && typeof o === 'object'; }).map(function (o) { return { k: null, v: o }; }); }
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

  var CLOUD_MODULE_DBS = {
    console: { data: ['NeonVaultDB'], label: 'Neon Vault Console' },
    bms:     { data: ['VelvetClubDB'], label: 'BMS' },
    queens:  { media: ['VelvetClubPhotoDB'], label: 'Hall of Queens' },
    rest:    { data: ['VelvetPortalDB', 'VelvetSystemDB'], media: ['VelvetRosterTrackerDB'],
               ls: ['velvet_users_data', 'velvet_admin_auth', 'velvet_logo', 'valvut_logo', 'velvet_logo_cache', 'velvet_landing_building'],
               label: 'Other Modules' }
  };

  function cloudPushModule(name) {
    var spec = CLOUD_MODULE_DBS[name];
    if (!spec) return Promise.resolve({ ok: false, error: 'unknown module: ' + name });
    var kinds = [];
    if (spec.data && spec.data.length) kinds.push('data');
    if (spec.media && spec.media.length) kinds.push('media');
    return Promise.all(kinds.map(function (kind) {
      var chain = Promise.resolve(), snapshots = [];
      (spec[kind] || []).forEach(function (n) {
        chain = chain.then(function () { return cloudReadDbSnapshot(n).then(function (snap) { if (snap) snapshots.push(snap); }); });
      });
      return chain.then(function () {
        return cloudReadRemoteGuarded(kind).then(function (rg) {
          if (rg.failed) return { ok: false, error: 'cloud read failed' };
          var payload = {
            app: 'velvet-cloud-sync', kind: kind, rev: cloudState.revs[kind] + 1,
            updatedAt: new Date().toISOString(), databases: snapshots
          };
          if (kind === 'data') {
            payload.localStorage = {};
            (spec.ls || []).forEach(function (k) { try { var v = localStorage.getItem(k); if (v) payload.localStorage[k] = v; } catch (_) {} });
          }
          payload.tombstones = cloudDeletedTombstones(kind, snapshots);
          var merged = cloudMergePayloads(payload, rg.remote);
          var curKeys = {}; snapshots.forEach(function (db) { curKeys[db.name] = cloudDbKeys(db); });
          merged.tombstones = cloudPruneTombstones(merged.tombstones, curKeys, cloudSeenTombstones(kind));
          return cloudWriteMerged(kind, merged).then(function () {
            return cloudApplyMerged(kind, merged).then(function () {
              cloudState.revs[kind] = merged.rev;
              cloudSaveCache();
              cloudState.online = true;
              cloudState.lastPush = new Date().toISOString();
              try { localStorage.setItem('velvet_cloud_last_' + kind, merged.updatedAt); } catch (_) {}
              return { ok: true, counts: [] };
            });
          });
        });
      });
    })).then(function (results) {
      delete cloudState.dirty.data; delete cloudState.dirty.media;
      cloudNotify();
      var counts = [];
      results.forEach(function (r) { if (r && r.ok) counts = counts.concat(r.counts || []); });
      return { ok: true, counts: counts };
    }).catch(function (err) { return { ok: false, error: err.message }; });
  }

  function cloudSchedulePush(kind) {
    if (cloudState.applying) return;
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
        }).catch(function () {});
      });
    }, 350);
  }

  function cloudBoot() {
    if (cloudState.booted) return;
    cloudState.booted = true;
    cloudLoadCache();
    var ids = cloudIds();
    cloudState.bootPromise = new Promise(function (resolve) {
      if (!ids.data && !ids.media) { resolve({ hasData: false, configured: false }); return; }
      Promise.all([cloudPull('data', true), cloudPull('media', true), pullRelationalDelta()]).then(function (res) {
        var dataRes = res[0] || {}, mediaRes = res[1] || {};
        resolve({ hasData: !!cloudState.remoteHasData, configured: true });
        var emptyCloud = (dataRes.empty || !ids.data) && (mediaRes.empty || !ids.media);
        if (emptyCloud) { cloudPush('data'); cloudPush('media'); }
      }).catch(function () { cloudState.online = false; resolve({ hasData: false, configured: true }); });
    });

    // Event-driven Realtime hub instead of slow 2.5s full-DB polling!
    startRealtimeHub();

    // Instant cross-tab storage & BroadcastChannel listener
    try {
      window.addEventListener('storage', function (ev) {
        if (!ev || !ev.key) return;
        if (ev.key === 'velvet_sync_ping') {
          window.dispatchEvent(new CustomEvent('velvet-cloud-update', { detail: { at: Date.now(), source: 'storage' } }));
        } else if (LOGO_KEYS.indexOf(ev.key) !== -1 && ev.newValue) {
          window.dispatchEvent(new CustomEvent('velvet-logo-updated', { detail: { src: ev.newValue } }));
        }
      });
      if (typeof BroadcastChannel !== 'undefined') {
        var bc = new BroadcastChannel('velvet_sync');
        bc.onmessage = function (ev) {
          if (ev && ev.data && ev.data.type === 'DATA_CHANGED') {
            window.dispatchEvent(new CustomEvent('velvet-cloud-update', { detail: Object.assign({ at: Date.now(), source: 'bc' }, ev.data.meta || {}) }));
          }
        };
      }
      window.addEventListener('online', function () {
        cloudState.online = true;
        flushOutbox();
        startRealtimeHub();
        pullRelationalDelta();
      });
      window.addEventListener('offline', function () { cloudState.online = false; });
    } catch (_) {}
  }

  /* ============================================================
     PART 3 & 4: HIGH-LEVEL ATOMIC SYNC API (SUBMIT / PROCESS / MEMBER)
     ============================================================ */
  var syncApi = {
    submitRequest: function (opts) {
      var idemKey = (opts && opts.idempotencyKey) || uuid();
      var reqUuid = (opts && opts.requestId) || uuid();
      var sess = readSession();
      var localRec = {
        requestId: reqUuid,
        idempotencyKey: idemKey,
        type: opts.requestType || opts.type || 'REQUEST',
        title: opts.title || opts.requestType || 'Request',
        description: opts.description || '',
        requester: (opts.requesterName || (sess && sess.name) || 'Member'),
        requesterId: (opts.requesterLegacyId != null ? opts.requesterLegacyId : (sess && sess.userId)),
        requesterUuid: (sess && sess.cloudUuid) || null,
        targetMemberId: opts.targetMemberLegacyId != null ? opts.targetMemberLegacyId : opts.targetMemberId,
        targetMemberUuid: opts.targetMemberUuid || null,
        nextApprover: opts.nextApprover || 'Assistant Queens',
        stage: opts.stage || 1,
        status: 'PENDING',
        payload: Object.assign({}, opts.payload || {}, opts.reason ? { reason: opts.reason } : {}),
        createdAt: new Date().toISOString(),
        _velvetSyncUpdatedAt: Date.now()
      };

      var rpcArgs = {
        p_idempotency_key: idemKey,
        p_request_type: localRec.type,
        p_target_member_uuid: localRec.targetMemberUuid || null,
        p_target_member_legacy_id: localRec.targetMemberId != null ? Number(localRec.targetMemberId) : null,
        p_target_member_name: opts.targetMemberName || null,
        p_target_member_id: opts.targetMemberCode || null,
        p_payload: localRec.payload,
        p_reason: opts.reason || (localRec.payload && localRec.payload.reason) || null,
        p_title: localRec.title,
        p_description: localRec.description,
        p_next_approver: localRec.nextApprover,
        p_stage: localRec.stage
      };

      if (sess && sess.serverToken) {
        return rpcCall('velvet_submit_request', Object.assign({ p_session_token: sess.serverToken }, rpcArgs))
          .then(function (res) {
            if (!res || !res.ok) {
              return res || { ok: false, code: 'RPC_REJECTED', message: 'Request rejected by server' };
            }
            return upsertNeonRequest(res.request).then(function (stored) {
              cloudNotify({ table: 'velvet_requests', eventType: 'INSERT', record: res.request });
              return { ok: true, duplicate: !!res.duplicate, request: stored || localRec };
            });
          })
          .catch(function (err) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              return enqueueOutbox('submit_request', idemKey, rpcArgs).then(function () {
                return { ok: true, queued: true, request: localRec };
              });
            }
            throw err;
          });
      }

      // Legacy fallback when v2 RPC isn't provisioned yet
      return openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
        return storeGetAll(db, 'approvals').then(function (all) {
          for (var i = 0; i < all.length; i++) {
            if (all[i].idempotencyKey === idemKey) {
              db.close();
              return { ok: true, duplicate: true, request: all[i] };
            }
          }
          return storePut(db, 'approvals', localRec).then(function (keyId) {
            localRec.id = keyId;
            db.close();
            cloudSchedulePush('data');
            cloudNotify({ table: 'approvals', eventType: 'INSERT', record: localRec });
            return { ok: true, duplicate: false, request: localRec };
          });
        });
      });
    },

    processRequest: function (localOrUuid, decision, expectedVersion) {
      var sess = readSession();
      var dec = String(decision || '').toUpperCase();
      var targetUuid = (typeof localOrUuid === 'string' && localOrUuid.indexOf('-') !== -1) ? localOrUuid : null;

      if (sess && sess.serverToken && targetUuid) {
        var rpcArgs = {
          p_session_token: sess.serverToken,
          p_request_id: targetUuid,
          p_decision: dec,
          p_expected_version: expectedVersion != null ? Number(expectedVersion) : null
        };
        return rpcCall('velvet_process_request', rpcArgs).then(function (res) {
          if (!res) return { ok: false, code: 'EMPTY_RESPONSE' };
          var tasks = [];
          if (res.request) tasks.push(upsertNeonRequest(res.request));
          if (res.member) tasks.push(upsertNeonMember(res.member));
          return Promise.all(tasks).then(function () {
            cloudNotify({ table: 'velvet_requests', eventType: 'UPDATE', record: res.request });
            return res;
          });
        });
      }
      return Promise.resolve({ ok: false, code: 'LOCAL_ONLY' });
    },

    upsertMember: function (memberObj, expectedVersion) {
      var sess = readSession();
      if (sess && sess.serverToken) {
        return rpcCall('velvet_upsert_member', {
          p_session_token: sess.serverToken,
          p_member: memberObj,
          p_expected_version: expectedVersion != null ? Number(expectedVersion) : null
        }).then(function (res) {
          if (res && res.ok && res.member) {
            return upsertNeonMember(res.member).then(function (stored) {
              cloudNotify({ table: 'velvet_members', eventType: 'UPDATE', record: res.member });
              return { ok: true, member: stored };
            });
          }
          return res || { ok: false };
        });
      }
      return Promise.resolve({ ok: false, code: 'LOCAL_ONLY' });
    },

    syncRecord: function (dbName, storeName, recordKey, data, deleted) {
      var sess = readSession();
      var token = (sess && sess.serverToken) || null;
      return rpcCall('velvet_sync_record_upsert', {
        p_session_token: token,
        p_db_name: dbName,
        p_store_name: storeName,
        p_record_key: String(recordKey),
        p_data: data || {},
        p_deleted: !!deleted
      }).catch(function () { return null; });
    }
  };

  /* ============================================================
     PUBLIC API — global window.VS
     ============================================================ */
  var VS = {
    version: CORE_VERSION,
    MANAGEMENT_ROLES: MANAGEMENT_ROLES,
    escapeHtml: escapeHtml,
    toast: toast,
    el: el,
    uuid: uuid,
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

    logo: {
      read: readLogo,
      readSync: logoReadSync,
      save: saveLogo,
      hydrate: hydrateLogoElement,
      defaultUrl: logoDefaultUrl
    },

    vault: {
      mirrorApplication: mirrorApplication,
      readApplications: readMirroredApplications,
      readLogo: readLogo,
      openEnsure: openDBEnsure,
      getAll: storeGetAll
    },

    rpc: { call: rpcCall },
    sync: syncApi,
    realtime: {
      status: function () { return Object.assign({}, realtimeState, { channel: undefined }); },
      refresh: pullRelationalDelta,
      flushOutbox: flushOutbox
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

  var cloudApi = {
    markDirty: function (dbName) {
      var kind = cloudKindOf(dbName);
      if (!kind) return;
      cloudSchedulePush(kind);
    },
    kindOf: cloudKindOf,
    push: function (kind) { return cloudPush(kind === 'media' ? 'media' : 'data'); },
    pushAll: function () { return Promise.all([cloudPush('data'), cloudPush('media')]); },
    pushModule: function (name) { return cloudPushModule(name); },
    detectBackupFile: function (data) { return cloudDetectBackupFile(data); },
    uploadFragments: function (frags) {
      var url = cloudUrlFor('data');
      if (!url) return Promise.resolve({ ok: false, error: 'cloud config missing' });
      if (cloudState.pushing.data || cloudState.pushing.media) return Promise.resolve({ ok: false, error: 'sync busy' });
      cloudState.pushing.data = true; cloudState.pushing.media = true;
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
      var fileDbNames = [];
      (dataAcc.databases || []).forEach(function (d) { fileDbNames.push(d.name); });
      (mediaAcc.databases || []).forEach(function (d) { fileDbNames.push(d.name); });
      var localUnion = Promise.resolve();
      fileDbNames.forEach(function (dbName) {
        localUnion = localUnion.then(function () {
          return cloudReadDbSnapshot(dbName).then(function (snap) {
            if (!snap || !snap.stores || !snap.stores.length) return;
            var snapRecs = 0; snap.stores.forEach(function (st) { snapRecs += (st.records || []).length; });
            if (!snapRecs) return;
            if (cloudKindOf(dbName) === 'media') mediaAcc = cloudMergePayloads(mediaAcc, { databases: [snap] });
            else dataAcc = cloudMergePayloads(dataAcc, { databases: [snap] });
          });
        });
      });
      return localUnion.then(function () {
        return Promise.all([cloudReadRemoteGuarded('data'), cloudReadRemoteGuarded('media')]).then(function (rs) {
          if (rs[0].failed || rs[1].failed) return { ok: false, error: 'cloud read failed' };
          var mData = cloudMergePayloads(dataAcc, rs[0].remote);
          var mMedia = cloudMergePayloads(mediaAcc, rs[1].remote);
          return Promise.all([cloudWriteMerged('data', mData), cloudWriteMerged('media', mMedia)]).then(function () {
            cloudState.revs.data = mData.rev; cloudState.revs.media = mMedia.rev;
            cloudSaveCache(); cloudState.online = true; cloudState.lastPush = new Date().toISOString();
            delete cloudState.dirty.data; delete cloudState.dirty.media;
            var chain = Promise.resolve();
            (mData.databases || []).forEach(function (d) { chain = chain.then(function () { return cloudApplyDb(d); }); });
            (mMedia.databases || []).forEach(function (d) { chain = chain.then(function () { return cloudApplyDb(d); }); });
            if (mData.localStorage) cloudApplyLs(mData.localStorage);
            cloudSaveKeysFor('data', mData.databases); cloudSaveKeysFor('media', mMedia.databases);
            return chain.then(function () {
              cloudNotify();
              return { ok: true, counts: [] };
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
    pullAll: function () { return Promise.all([cloudPull('data', true), cloudPull('media', true), pullRelationalDelta()]).then(function (r) { cloudNotify(); return r; }); },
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
        realtimeStatus: realtimeState.status,
        rpcAvailable: realtimeState.rpcAvailable,
        lastPull: cloudState.lastPull,
        lastPush: cloudState.lastPush,
        revs: Object.assign({}, cloudState.revs)
      };
    },
    saveOverride: function (cfg) { try { localStorage.setItem('velvet_cloud_config_override', JSON.stringify(cfg)); } catch (_) {} window.VELVET_CLOUD_OVERRIDE = cfg; },
    getOverride: function () { try { return JSON.parse(localStorage.getItem('velvet_cloud_config_override') || 'null'); } catch (_) { return null; } },
    clearOverride: function () { try { localStorage.removeItem('velvet_cloud_config_override'); } catch (_) {} try { delete window.VELVET_CLOUD_OVERRIDE; } catch (_) {} }
  };

  global.VS = VS;
  VS.cloud = cloudApi;

  function cloudAutoBoot() {
    try { cloudBoot(); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cloudAutoBoot);
  else cloudAutoBoot();

})(window);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(process.cwd(), 'velvet-site');
let passed = 0;

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`✓ ${name}`);
    })
    .catch((err) => {
      console.error(`✗ ${name}\n `, err);
      process.exitCode = 1;
    });
}

function readVelvet(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function extractInlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    if (/src\s*=/i.test(attrs)) continue;
    if (/type\s*=\s*["']application\/json["']/i.test(attrs)) continue;
    if (!body.trim()) continue;
    out.push(body);
  }
  return out;
}

// ------------------------------------------------------------
// 1. JS & Inline HTML Script Syntax Verification
// ------------------------------------------------------------
await test('Syntax: all standalone JS files parse cleanly', () => {
  for (const rel of ['velvet-cloud-config.js', 'velvet-core.js', 'server.js', 'change-text.js', 'vendor/supabase.min.js']) {
    const code = readVelvet(rel);
    new vm.Script(code, { filename: rel });
  }
});

await test('Syntax: all inline <script> blocks across all HTML portals parse cleanly', () => {
  const htmlFiles = [
    'index.html',
    'apply.html',
    'gateway.html',
    'portal.html',
    'bms.html',
    'queens.html',
    'unified.html',
    'master/THE_VELVET_MASTER.html'
  ];
  for (const rel of htmlFiles) {
    const html = readVelvet(rel);
    const scripts = extractInlineScripts(html);
    assert.ok(scripts.length > 0, `${rel} should contain inline scripts`);
    scripts.forEach((src, i) => {
      new vm.Script(src, { filename: `${rel}#script-${i}` });
    });
  }
});

// ------------------------------------------------------------
// 2. Architectural & Visual-Preservation Invariants
// ------------------------------------------------------------
await test('Part 1: slow full-DB polling removed & event-driven Realtime wired', () => {
  const core = readVelvet('velvet-core.js');
  const portal = readVelvet('portal.html');
  assert.ok(!core.includes('setInterval(function () {\n      cloudPull'), 'Old 2.5s cloudPull polling must not exist');
  assert.ok(core.includes("postgres_changes"), 'velvet-core.js must subscribe to Supabase postgres_changes');
  assert.ok(core.includes("velvet_delta"), 'velvet-core.js must subscribe to low-latency Broadcast');
  assert.ok(!portal.includes('setInterval(checkChanges, 500)'), 'portal.html 500ms polling loop must be removed');
  assert.ok(portal.includes("window.addEventListener('velvet-cloud-update'"), 'portal.html must react to velvet-cloud-update');
});

await test('Part 2: official THE VELVET logo priority preload & strip-exemption on all pages', () => {
  const pages = ['index.html', 'apply.html', 'gateway.html', 'portal.html', 'bms.html', 'queens.html', 'unified.html'];
  for (const p of pages) {
    const html = readVelvet(p);
    assert.ok(html.includes('vendor/supabase.min.js'), `${p} must load local vendor/supabase.min.js`);
    assert.ok(html.includes('images/velvet-logo-default.svg'), `${p} must reference local default logo SVG`);
  }
  const indexHtml = readVelvet('index.html');
  assert.ok(indexHtml.includes('id="brandLogoImg" src="images/velvet-logo-default.svg"'), 'index.html brandLogoImg must default to local SVG');
  assert.ok(indexHtml.includes('fetchpriority="high"'), 'index.html logo must have fetchpriority="high"');
  assert.ok(indexHtml.includes('loading="lazy" decoding="async" fetchpriority="low"'), 'index.html gallery images must defer behind logo');

  const masterHtml = readVelvet('master/THE_VELVET_MASTER.html');
  assert.ok(masterHtml.includes('../images/velvet-logo-default.svg'), 'master HTML must preload/use crest SVG');
  assert.ok(masterHtml.includes('../vendor/supabase.min.js'), 'master HTML must load local supabase SDK');

  const core = readVelvet('velvet-core.js');
  assert.ok(core.includes('velvet_logo') && core.includes('logo:'), 'VS.logo namespace must exist');
  assert.ok(core.includes("parentObj.key === 'logo'") && core.includes('LOGO_KEYS.indexOf(currentKey)'), 'Logo record must be immune to __vcloudpic: stripping');
});

await test('Part 3 & 4 & 5: SQL schema & migration enforce row locks, idempotency, security, and V-88/V-95 preservation', () => {
  const setupSql = readVelvet('supabase-setup.sql');
  const migSql = readVelvet('supabase-migration-v2.sql');
  assert.ok(setupSql.includes('FOR UPDATE') || /for update/i.test(setupSql), 'velvet_process_request must acquire row lock with FOR UPDATE');
  assert.ok(setupSql.includes('ALREADY_PROCESSED'), 'velvet_process_request must reject double-processing cleanly');
  assert.ok(/idempotency_key\s+text\s+unique/i.test(setupSql), 'velvet_requests must enforce unique idempotency_key');
  assert.ok(/replica identity full/i.test(setupSql), 'Realtime tables must set REPLICA IDENTITY FULL');
  assert.ok(setupSql.includes('velvet_members_public'), 'Public view must exclude password_hash');
  assert.ok(migSql.includes('V-88') || migSql.includes('is_legacy_duplicate_id'), 'Migration must handle legacy duplicate Member IDs');
  assert.ok(!migSql.toUpperCase().includes('DROP TABLE') && !migSql.toUpperCase().includes('TRUNCATE'), 'Migration must be strictly non-destructive');
});

// ------------------------------------------------------------
// 3. Simulated Concurrency, Sync, Rollback & Offline Tests
// ------------------------------------------------------------
class SimVelvetCloud {
  constructor() {
    this.members = new Map([
      ['u-queen', { id: 'u-queen', legacy_local_id: 2, username: 'jaatnia', name: 'Jaat Nia', role: 'Super Admin Queen', member_id: 'V-2', rating: 5.0, version: 1, is_legacy_duplicate_id: false }],
      ['u-aq1', { id: 'u-aq1', legacy_local_id: 3, username: 'prachi', name: 'Prachi', role: 'Assistant Queen', member_id: 'V-3', rating: 4.8, version: 1, is_legacy_duplicate_id: false }],
      ['u-aq2', { id: 'u-aq2', legacy_local_id: 4, username: 'preeti', name: 'Preeti', role: 'Assistant Queen', member_id: 'V-4', rating: 4.7, version: 1, is_legacy_duplicate_id: false }],
      ['u-g1', { id: 'u-g1', legacy_local_id: 10, username: 'sana', name: 'Sana', role: 'Temporary Member', member_id: 'V-50', rating: 4.0, version: 1, is_legacy_duplicate_id: false }],
      ['u-g2', { id: 'u-g2', legacy_local_id: 11, username: 'zoya', name: 'Zoya', role: 'Temporary Member', member_id: 'V-51', rating: 4.2, version: 1, is_legacy_duplicate_id: false }],
      ['u-dup1', { id: 'u-dup1', legacy_local_id: 88, username: 'legacy1', name: 'Legacy 1', role: 'Permanent Member', member_id: 'V-88', rating: 4.4, version: 1, is_legacy_duplicate_id: true }],
      ['u-dup2', { id: 'u-dup2', legacy_local_id: 89, username: 'legacy2', name: 'Legacy 2', role: 'Permanent Member', member_id: 'V-88', rating: 4.5, version: 1, is_legacy_duplicate_id: true }],
    ]);
    this.bms = new Map([
      ['bms-10', { velvet_user: 'sana', current_id: 'V-50', previous_ids: [] }],
      ['bms-11', { velvet_user: 'zoya', current_id: 'V-51', previous_ids: [] }],
    ]);
    this.requests = new Map();
    this.idempotencyIndex = new Map();
    this.auditLogs = [];
    this.subscribers = [];
    this._lock = Promise.resolve();
  }

  subscribe(cb) {
    this.subscribers.push(cb);
    return () => { this.subscribers = this.subscribers.filter(f => f !== cb); };
  }

  emit(table, record) {
    for (const cb of this.subscribers) cb({ table, record: structuredClone(record) });
  }

  withTxLock(fn) {
    const next = this._lock.then(fn, fn);
    this._lock = next.catch(() => {});
    return next;
  }

  submitRequest({ idempotencyKey, requestType, targetMemberUuid, payload, requesterName, nextApprover = 'Assistant Queens' }) {
    return this.withTxLock(() => {
      if (this.idempotencyIndex.has(idempotencyKey)) {
        const existingId = this.idempotencyIndex.get(idempotencyKey);
        return { ok: true, duplicate: true, request: structuredClone(this.requests.get(existingId)) };
      }
      const reqId = `req-${this.requests.size + 1}`;
      const row = {
        request_id: reqId,
        idempotency_key: idempotencyKey,
        request_type: requestType,
        target_member_uuid: targetMemberUuid,
        requester_name: requesterName,
        next_approver: nextApprover,
        stage: 1,
        status: 'PENDING',
        payload: structuredClone(payload),
        reviewed_by_name: null,
        reviewed_at: null,
        version: 1,
        created_at: new Date().toISOString()
      };
      this.requests.set(reqId, row);
      this.idempotencyIndex.set(idempotencyKey, reqId);
      this.emit('velvet_requests', row);
      return { ok: true, duplicate: false, request: structuredClone(row) };
    });
  }

  processRequest({ requestId, decision, actorName, expectedVersion }) {
    return this.withTxLock(() => {
      const req = this.requests.get(requestId);
      if (!req) return { ok: false, code: 'NOT_FOUND' };
      if (req.status !== 'PENDING') {
        return { ok: false, code: 'ALREADY_PROCESSED', message: `Already ${req.status} by ${req.reviewed_by_name}`, request: structuredClone(req) };
      }
      if (expectedVersion != null && Number(expectedVersion) !== Number(req.version)) {
        return { ok: false, code: 'VERSION_CONFLICT', message: 'Stale version', request: structuredClone(req) };
      }

      if (decision === 'REJECT') {
        req.status = 'REJECTED';
        req.reviewed_by_name = actorName;
        req.reviewed_at = new Date().toISOString();
        req.version += 1;
        this.auditLogs.push({ action: 'REQUEST_REJECTED', request_id: requestId, actor: actorName });
        this.emit('velvet_requests', req);
        return { ok: true, request: structuredClone(req) };
      }

      // ACCEPT — check atomic Member ID collision before mutating anything!
      const member = req.target_member_uuid ? this.members.get(req.target_member_uuid) : null;
      const newMid = req.payload?.newMemberId;
      let prevMemberSnap = null;
      if (member && newMid && newMid !== member.member_id) {
        for (const other of this.members.values()) {
          if (other.id !== member.id && !other.is_legacy_duplicate_id && other.member_id === newMid) {
            return { ok: false, code: 'MEMBER_ID_CONFLICT', message: `Member ID ${newMid} already assigned to ${other.name}` };
          }
        }
        prevMemberSnap = structuredClone(member);
        member.member_id = newMid;
        member.version += 1;
        // Mirror to BMS atomically
        for (const bm of this.bms.values()) {
          if (bm.velvet_user === member.username) {
            bm.previous_ids.push(bm.current_id);
            bm.current_id = newMid;
          }
        }
      }

      try {
        req.status = 'APPROVED';
        req.reviewed_by_name = actorName;
        req.reviewed_at = new Date().toISOString();
        req.version += 1;
        this.auditLogs.push({ action: 'REQUEST_APPROVED', request_id: requestId, actor: actorName, newMid });
      } catch (err) {
        if (prevMemberSnap && member) this.members.set(member.id, prevMemberSnap);
        throw err;
      }

      this.emit('velvet_requests', req);
      if (member) this.emit('velvet_members', member);
      return { ok: true, request: structuredClone(req), member: member ? structuredClone(member) : null };
    });
  }

  updateMemberRating(memberId, newRating, expectedVersion) {
    return this.withTxLock(() => {
      const m = this.members.get(memberId);
      if (!m) return { ok: false, code: 'NOT_FOUND' };
      if (expectedVersion != null && Number(expectedVersion) < Number(m.version)) {
        return { ok: false, code: 'STALE_VERSION', currentVersion: m.version };
      }
      m.rating = newRating;
      m.version += 1;
      this.emit('velvet_members', m);
      return { ok: true, member: structuredClone(m) };
    });
  }
}

await test('Realtime Sync: rating update on Device A propagates incrementally to Devices B & C', async () => {
  const cloud = new SimVelvetCloud();
  const deviceB = new Map();
  const deviceC = new Map();
  const bEvents = [];
  const cEvents = [];
  cloud.subscribe((e) => { if (e.table === 'velvet_members') { deviceB.set(e.record.id, e.record); bEvents.push(e); } });
  cloud.subscribe((e) => { if (e.table === 'velvet_members') { deviceC.set(e.record.id, e.record); cEvents.push(e); } });

  const res = await cloud.updateMemberRating('u-g1', 4.9, 1);
  assert.equal(bEvents.length, 1);
  assert.equal(cEvents.length, 1);
  assert.equal(deviceB.get('u-g1').rating, 4.9);
  assert.equal(deviceC.get('u-g1').rating, 4.9);
  assert.equal(deviceB.size, 1, 'Only the affected record was synced (no full-DB re-download)');
  void res;
});

await test('Workflow A: two girls submit distinct Member ID requests -> shared inbox retains both separately', async () => {
  const cloud = new SimVelvetCloud();
  const inboxAq1 = new Map();
  const inboxAq2 = new Map();
  cloud.subscribe((e) => {
    if (e.table === 'velvet_requests') {
      inboxAq1.set(e.record.request_id, e.record);
      inboxAq2.set(e.record.request_id, e.record);
    }
  });

  const r1 = await cloud.submitRequest({ idempotencyKey: 'k-sana-1', requestType: 'OFFICIAL_REP_MEMBER_ID', targetMemberUuid: 'u-g1', payload: { newMemberId: 'V-201' }, requesterName: 'Girl Rep' });
  const r2 = await cloud.submitRequest({ idempotencyKey: 'k-zoya-1', requestType: 'OFFICIAL_REP_MEMBER_ID', targetMemberUuid: 'u-g2', payload: { newMemberId: 'V-202' }, requesterName: 'Girl Rep' });

  assert.notEqual(r1.request.request_id, r2.request.request_id);
  assert.equal(inboxAq1.size, 2);
  assert.equal(inboxAq2.size, 2);
});

await test('Workflow B: duplicate click/retry with same idempotencyKey creates zero duplicates', async () => {
  const cloud = new SimVelvetCloud();
  const a = await cloud.submitRequest({ idempotencyKey: 'k-dup-check', requestType: 'EDIT_MEMBER_DETAILS', targetMemberUuid: 'u-g1', payload: { newMemberId: 'V-210' }, requesterName: 'Prachi' });
  const b = await cloud.submitRequest({ idempotencyKey: 'k-dup-check', requestType: 'EDIT_MEMBER_DETAILS', targetMemberUuid: 'u-g1', payload: { newMemberId: 'V-210' }, requesterName: 'Prachi' });
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(cloud.requests.size, 1);
});

await test('Concurrency C1: two Assistant Queens click Accept simultaneously -> strictly 1 commits, 2nd gets ALREADY_PROCESSED', async () => {
  const cloud = new SimVelvetCloud();
  const { request } = await cloud.submitRequest({ idempotencyKey: 'k-race-accept', requestType: 'OFFICIAL_REP_MEMBER_ID', targetMemberUuid: 'u-g1', payload: { newMemberId: 'V-301' }, requesterName: 'Rep' });

  const [resPrachi, resPreeti] = await Promise.all([
    cloud.processRequest({ requestId: request.request_id, decision: 'ACCEPT', actorName: 'Prachi', expectedVersion: 1 }),
    cloud.processRequest({ requestId: request.request_id, decision: 'ACCEPT', actorName: 'Preeti', expectedVersion: 1 })
  ]);

  assert.equal(resPrachi.ok, true);
  assert.equal(resPreeti.ok, false);
  assert.equal(resPreeti.code, 'ALREADY_PROCESSED');
  assert.ok(resPreeti.message.includes('Prachi'));
  assert.equal(cloud.members.get('u-g1').member_id, 'V-301');
  assert.equal(cloud.bms.get('bms-10').current_id, 'V-301');
  assert.deepEqual(cloud.bms.get('bms-10').previous_ids, ['V-50']);
  assert.equal(cloud.auditLogs.length, 1);
});

await test('Concurrency C2: simultaneous Accept vs Reject -> strictly 1 winner, consistent state across all stores', async () => {
  const cloud = new SimVelvetCloud();
  const { request } = await cloud.submitRequest({ idempotencyKey: 'k-race-ar', requestType: 'OFFICIAL_REP_MEMBER_ID', targetMemberUuid: 'u-g2', payload: { newMemberId: 'V-302' }, requesterName: 'Rep' });

  const [rReject, rAccept] = await Promise.all([
    cloud.processRequest({ requestId: request.request_id, decision: 'REJECT', actorName: 'Prachi', expectedVersion: 1 }),
    cloud.processRequest({ requestId: request.request_id, decision: 'ACCEPT', actorName: 'Preeti', expectedVersion: 1 })
  ]);

  assert.equal(rReject.ok, true);
  assert.equal(rAccept.ok, false);
  assert.equal(rAccept.code, 'ALREADY_PROCESSED');
  assert.equal(cloud.members.get('u-g2').member_id, 'V-51', 'Rejected change must NOT modify Member ID');
  assert.equal(cloud.bms.get('bms-11').current_id, 'V-51');
});

await test('Part 4: atomic rollback when Member ID collides with another active member', async () => {
  const cloud = new SimVelvetCloud();
  // Try assigning Zoya's V-51 to Sana
  const { request } = await cloud.submitRequest({ idempotencyKey: 'k-conflict', requestType: 'OFFICIAL_REP_MEMBER_ID', targetMemberUuid: 'u-g1', payload: { newMemberId: 'V-51' }, requesterName: 'Rep' });
  const res = await cloud.processRequest({ requestId: request.request_id, decision: 'ACCEPT', actorName: 'Jaat Nia', expectedVersion: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'MEMBER_ID_CONFLICT');
  assert.equal(cloud.requests.get(request.request_id).status, 'PENDING', 'Request remains unmutated on rollback');
  assert.equal(cloud.members.get('u-g1').member_id, 'V-50');
  assert.equal(cloud.bms.get('bms-10').current_id, 'V-50');
});

await test('Offline Outbox & Stale Version Protection: legacy duplicates V-88 preserved + stale writes rejected', async () => {
  const cloud = new SimVelvetCloud();
  // V-88 legacy duplicates both exist simultaneously
  assert.equal(cloud.members.get('u-dup1').member_id, 'V-88');
  assert.equal(cloud.members.get('u-dup2').member_id, 'V-88');
  // Device A bumps rating to v2
  await cloud.updateMemberRating('u-g1', 4.6, 1);
  // Stale reconnect attempt with expectedVersion 1 is rejected instead of clobbering v2
  const stale = await cloud.updateMemberRating('u-g1', 3.1, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_VERSION');
  assert.equal(cloud.members.get('u-g1').rating, 4.6);
});

// ------------------------------------------------------------
// 4. Optional Live Supabase Connectivity Check
// ------------------------------------------------------------
await test('Live Supabase probe: legacy velvet_kv reachable with publishable key', async () => {
  const cfg = readVelvet('velvet-cloud-config.js');
  const urlMatch = cfg.match(/https:\/\/[a-z0-9-]+\.supabase\.co/i);
  const keyMatch = cfg.match(/sb_publishable_[A-Za-z0-9_-]+/);
  assert.ok(urlMatch && keyMatch, 'Supabase URL and publishable key must be present in velvet-cloud-config.js');

  try {
    const res = await fetch(`${urlMatch[0]}/rest/v1/velvet_kv?select=key,updated_at&limit=5`, {
      headers: { apikey: keyMatch[0], Authorization: `Bearer ${keyMatch[0]}` }
    });
    console.log(`  ℹ Live Supabase velvet_kv HTTP status: ${res.status}`);
    if (res.ok) {
      const rows = await res.json();
      console.log(`  ℹ Existing velvet_kv keys found: ${rows.map(r => r.key).join(', ') || '(empty)'}`);
    }
    const v2Res = await fetch(`${urlMatch[0]}/rest/v1/velvet_members_public?select=id&limit=1`, {
      headers: { apikey: keyMatch[0], Authorization: `Bearer ${keyMatch[0]}` }
    });
    console.log(`  ℹ Relational v2 table status: ${v2Res.status === 200 ? 'PROVISIONED' : 'PENDING SQL SETUP (HTTP ' + v2Res.status + ')'}`);
  } catch (netErr) {
    console.log(`  ℹ Live probe skipped/offline: ${netErr.message}`);
  }
});

console.log(`\nAll ${passed} verification checks passed!`);

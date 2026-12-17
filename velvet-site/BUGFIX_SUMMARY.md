# THE VELVET — Technical Bugfix Summary

All fixes preserve 100% of the existing THE VELVET UI/UX, colors, layouts, typography, animations, navigation, portals, and branding while upgrading the backend synchronization, request workflow, security, and logo loading pipeline.

---

## Root Causes & Fixes Implemented

### 1. Slow Polling & Full-Database Re-Downloads → Event-Driven Supabase Realtime
- **Problem:** `velvet-core.js` previously relied on a `2500ms` full-snapshot `setInterval` polling `velvet_kv`, while `portal.html` polled IndexedDB every `500ms` with `lastPushCount`. On multi-device edits, updates lagged or collided when entire DB blobs overwrote newer records.
- **Fix:**
  - Bundled `@supabase/supabase-js` locally at `vendor/supabase.min.js`.
  - Replaced polling with Supabase Realtime (`postgres_changes` across all core tables + low-latency `velvet_delta` Broadcast + `BroadcastChannel('velvet_sync')` + `storage` events).
  - Replaced `portal.html`'s `500ms` polling loop with reactive `velvet-cloud-update` listeners and debounced rendering.
  - Added incremental IndexedDB upsert logic (`upsertNeonMember`, `upsertNeonRequest`, `upsertBmsMemberFromRemote`) guarded by `_cloudVersion` and `_velvetSyncUpdatedAt` so outdated writes never overwrite newer cloud data.
  - Implemented persistent IndexedDB offline `outbox` replay (`flushOutbox`) on reconnect with idempotency keys.

### 2. Official THE VELVET Logo Disappearing During Image Loads → Priority Preload & Multi-Layer Local Cache
- **Problem:** Non-essential gallery/profile images loaded alongside or ahead of the crest logo, and remote media sync could strip or delay the logo while large payloads downloaded.
- **Fix:**
  - Created an instant local vector crest asset (`images/velvet-logo-default.svg`) used as immediate initial fallback instead of blank/broken images.
  - Added `<link rel="preload" href="images/velvet-logo-default.svg" as="image" />` and `fetchpriority="high" decoding="sync" loading="eager"` on logo `<img>` elements across `index.html`, `apply.html`, `gateway.html`, `portal.html`, `unified.html`, and `master/THE_VELVET_MASTER.html`.
  - Added `loading="lazy" decoding="async" fetchpriority="low"` to non-essential gallery/hero photos on `index.html`.
  - Built `VS.logo` (`read`, `readSync`, `save`, `hydrate`) caching across `localStorage`, browser `Cache API` (`velvet-logo-cache-v1`), and IndexedDB (`VelvetPortalDB.settings`), explicitly immune to `__vcloudpic:` placeholder stripping.

### 3. Assistant Queen Request Delivery, Duplicates & Race Conditions → Atomic Row-Locked Approval Engine
- **Problem:** Requests lacked unique UUIDs/idempotency keys, could duplicate on double-click/slow connections, lacked atomic row locking when two Assistant Queens clicked simultaneously, and sometimes stayed only inside one local IndexedDB store.
- **Fix:**
  - Assigned every new request a unique UUID (`request_id`) and client-generated `idempotency_key` (`UNIQUE` in PostgreSQL `public.velvet_requests`) + UI double-click button lock (`submitApprovalSafe` + `_inFlightReqActions`).
  - Added `velvet_submit_request` and `velvet_process_request` PostgreSQL `SECURITY DEFINER` RPCs using `SELECT ... FOR UPDATE` row locking so simultaneous Accept/Accept or Accept/Reject clicks commit strictly one winner and return `ALREADY_PROCESSED` with the reviewer's name/timestamp to concurrent callers.
  - Multiple pending requests from different girls remain separate in `velvet_requests` and render together in every Assistant Queen's shared live inbox without disappearing when another Queen opens the portal.

### 4. Member ID Change Synchronization Across Portals & BMS → Single Atomic Transaction + BMS Mirror
- **Problem:** Approving a Member ID change updated `NeonVaultDB.users` locally on one device but did not reliably propagate atomically to `velvet_members`, BMS (`VelvetClubDB.members`), `velvet_bms_members`, active sessions, and audit logs.
- **Fix:**
  - `velvet_process_request` executes status transition, Member ID uniqueness validation, `velvet_members.member_id` update, `velvet_bms_members.current_id` + `previous_ids` history update, `velvet_notifications`, and immutable `velvet_audit_logs` inside a single PostgreSQL transaction (full rollback on conflict or failure).
  - Updated `upsertNeonMember`, `syncMemberIdInBmsLocal`, and `bms.html` IndexedDB write hooks (also fixing an asynchronous `tx.oncomplete` scoping bug in `bms.html`) so BMS immediately reflects updated Member IDs and profile changes in real time.

### 5. Security & XSS Hardening
- **Fix:**
  - Replaced plaintext password exposure on read with `velvet_members_public` view + server-verified `velvet_auth_login` / `velvet_sessions` tokens (`pgcrypto` bcrypt hashes with legacy plain-password upgrade support).
  - Escaped dynamic user-supplied strings via `escapeHtml(...)` / `escHtml(...)` in `portal.html` approval inboxes/dropdowns and `bms.html` search results/profiles.
  - Fixed duplicate `velvet-cloud-update` listener in `unified.html`, hardcoded `/home/user/...` paths in `build.py`, and missing `<base href="../">` in `master/THE_VELVET_MASTER.html`.

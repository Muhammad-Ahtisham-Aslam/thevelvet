# THE VELVET — Data Migration, Backup & Real-Time Verification Guide

## 1. Zero-Data-Loss Migration Guarantees

- **`public.velvet_kv` is NEVER deleted or wiped.** All existing KV snapshots remain intact alongside the relational v2 tables.
- **Historic Duplicate Member IDs Preserved:** Legacy member accounts that already share `V-88` and `V-95` are marked with `is_legacy_duplicate_id = TRUE` in `velvet_members` so existing profiles remain intact while newly assigned Member IDs enforce strict uniqueness (`idx_velvet_members_unique_active_id`).
- **Pre-SQL Fallback Support:** Until `supabase-setup.sql` is executed in Supabase SQL Editor, `velvet-core.js` detects missing v2 RPCs cleanly and continues reading/writing `velvet_kv` + BroadcastChannel + Realtime `velvet_kv` notifications without crashing.

---

## 2. Running the Non-Destructive KV → Relational Migration

Execute `supabase-migration-v2.sql` in Supabase SQL Editor:
```sql
SELECT * FROM public.velvet_migrate_from_kv();
```
Verify row counts immediately afterward:
```sql
SELECT
  (SELECT count(*) FROM public.velvet_members)       AS members_count,
  (SELECT count(*) FROM public.velvet_requests)      AS requests_count,
  (SELECT count(*) FROM public.velvet_bms_members)   AS bms_members_count,
  (SELECT count(*) FROM public.velvet_system_settings) AS settings_count;
```

---

## 3. Rollback & Export Backups

Before any major change:
1. Open **Master System** or `portal.html` and click **Export Total Backup** (`velvet-total-backup-*.json`), which exports all 6 IndexedDB databases (`NeonVaultDB`, `VelvetClubDB`, `VelvetPortalDB`, `VelvetSystemDB`, `VelvetRosterTrackerDB`, `VelvetClubPhotoDB`) plus localStorage settings.
2. Notice the upload/import helpers in `velvet-core.js` support restoring snapshots without losing local branding.

---

## 4. Automated Test Suite

Run the included verification suite from the project root:
```bash
node tests/velvet-sync-verify.mjs
```

The automated test suite validates:
1. JavaScript syntax across all standalone `.js` files and inline `<script>` tags across every `.html` page.
2. Multi-device Realtime delta propagation simulation (Device A change propagates incrementally to Devices B and C without full-DB download).
3. Two independent Member ID change requests from different girls keeping distinct UUIDs in the shared Assistant Queen inbox.
4. Concurrent `Accept + Accept` and `Accept + Reject` race condition enforcement (strict single winner + `"ALREADY_PROCESSED"` with reviewer attribution for late callers).
5. Idempotency / duplicate-click protection (`idempotencyKey` deduplication).
6. Atomic Member ID transaction rollback when target Member ID collides with another member.
7. Official logo preload tags (`<link rel="preload">`, `fetchpriority="high"`, `decoding="sync"`, `loading="eager"`), local fallback (`images/velvet-logo-default.svg`), and protection from `__vcloudpic:` stripping.
8. Offline queue enqueueing, reconnect replay ordering, and stale `_cloudVersion` rejection.
9. Legacy `V-88` and `V-95` duplicate preservation during migration.
10. Live Supabase connectivity probe (`velvet_kv` presence & v2 RPC availability status).

# THE VELVET — Deployment & Supabase Setup Guide

This guide explains how to deploy the repaired **THE VELVET** platform and activate the instant Supabase Realtime & transactional approval workflow while preserving 100% of existing data.

---

## 1. Supabase Configuration

The frontend connects to Supabase using the project credentials in `velvet-cloud-config.js` and the local vendored `@supabase/supabase-js` SDK at `vendor/supabase.min.js` (no external CDN dependency required):

- **Project URL**: `https://xbpbfsmnqtetnhfcbmki.supabase.co`
- **Publishable Key**: `sb_publishable_upp62gEOG4Nd1ELXWkVBJg_HbiYlccs`
- **Real-Time Channel**: `velvet-realtime-v2`

> **Security Note**: Never place the `service_role` secret key in client-side code (`velvet-cloud-config.js`, HTML files, or `velvet-core.js`). Only the publishable anon key is embedded in client files. All sensitive operations run through hardened `SECURITY DEFINER` PostgreSQL RPC functions.

---

## 2. Step-by-Step Database Provisioning (Zero Data Loss)

Run the SQL scripts **in order** inside your Supabase Dashboard → **SQL Editor**:

### Step A — Provision Relational Tables, RLS, Realtime & Atomic RPCs
Open `supabase-setup.sql`, paste its full contents into a new query in Supabase SQL Editor, and run it.

This creates (idempotently, without dropping any existing table):
- `public.velvet_kv` (preserved untouched for backward compatibility)
- `public.velvet_members` + public view `public.velvet_members_public` (strips `password_hash`)
- `public.velvet_requests` (with `UNIQUE(idempotency_key)` and UUID `request_id`)
- `public.velvet_audit_logs` (append-only audit trail)
- `public.velvet_system_settings`, `public.velvet_notices`, `public.velvet_notifications`, `public.velvet_elections`, `public.velvet_complaints`, `public.velvet_mgmt_messages`, `public.velvet_member_messages`, `public.velvet_bms_members`, `public.velvet_candidates`, `public.velvet_queens_eras`, `public.velvet_sync_records`, `public.velvet_sessions`
- Sets `REPLICA IDENTITY FULL` and adds all tables to `supabase_realtime`
- Installs row-locked `SECURITY DEFINER` RPCs:
  - `velvet_auth_login` / `velvet_auth_logout`
  - `velvet_submit_request` (idempotent per request)
  - `velvet_process_request` (`SELECT ... FOR UPDATE` row lock + atomic Member ID update & BMS mirror)
  - `velvet_upsert_member` (optimistic version guard + Member ID uniqueness check)
  - `velvet_sync_record_upsert` / `velvet_update_setting`

### Step B — Run Non-Destructive KV → Relational Migration
Open `supabase-migration-v2.sql`, paste it into Supabase SQL Editor, and run:
```sql
SELECT * FROM public.velvet_migrate_from_kv();
```
This safely copies all existing members, approvals, BMS records, candidates, Hall of Queens eras/photos, and the official logo from `public.velvet_kv` into the new relational tables—preserving historic duplicate IDs (`V-88`, `V-95`) via `is_legacy_duplicate_id = TRUE`.

---

## 3. Running THE VELVET Locally or in Production

### Option A — Built-in Node.js Server
```bash
cd velvet-site
npm install   # optional (server.js uses only Node built-in modules)
npm start     # starts on PORT (default 5173, set PORT=3000 if needed)
```
Access:
- Official Landing Page: `http://localhost:5173/index.html`
- Application Page: `http://localhost:5173/apply.html`
- Secure Gateway: `http://localhost:5173/gateway.html`
- Management Console: `http://localhost:5173/portal.html`
- BMS Portal: `http://localhost:5173/bms.html`
- Hall of Queens: `http://localhost:5173/queens.html`
- Unified Executive Portal: `http://localhost:5173/unified.html`
- All-in-One Master File: `http://localhost:5173/master/THE_VELVET_MASTER.html`

### Option B — Static Hosting (Vercel / Netlify / Cloudflare Pages / S3)
Deploy the entire `velvet-site/` directory as a static site (ensure `vendor/`, `images/`, and `master/` subdirectories are included). `velvet-core.js` automatically connects directly to Supabase Realtime over WSS + HTTPS REST.

---

## 4. Verification Checklist After Deploying

1. Open two devices/browsers side-by-side logged into `portal.html`.
2. Verify the **THE VELVET** official logo renders immediately on load across `index.html`, `gateway.html`, `apply.html`, `portal.html`, `bms.html`, `unified.html`, and `master/THE_VELVET_MASTER.html`.
3. Update a member rating on Device A -> verify Device B updates within 1–2 seconds without refreshing.
4. Submit two distinct Member ID change requests -> verify both Assistant Queens see both requests separately in the shared inbox.
5. Have two Assistant Queens click Accept on the same request simultaneously -> verify only one succeeds and the second receives `"Already processed by ..."`.
6. Complete a Member ID change -> verify `portal.html`, `bms.html`, and `gateway.html` reflect the new Member ID immediately.

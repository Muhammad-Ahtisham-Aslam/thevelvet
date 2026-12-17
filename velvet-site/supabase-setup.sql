-- ============================================================================
-- THE VELVET — Production Real-Time Schema, Atomic RPCs & Hardened RLS (v2)
-- Safe, idempotent, ZERO-DATA-LOSS setup for Supabase PostgreSQL
-- Target Project: https://xbpbfsmnqtetnhfcbmki.supabase.co
--
-- HOW TO RUN:
--   1. Open Supabase Dashboard -> SQL Editor -> New Query
--   2. Paste this entire file and click RUN
--   3. Existing `public.velvet_kv` data is preserved untouched.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 0. LEGACY KV TABLE (Preserved intact for backward compat & zero-loss import)
-- ----------------------------------------------------------------------------
create table if not exists public.velvet_kv (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 1. AUTOMATIC VERSION & UPDATED_AT TRIGGER FUNCTION
-- ----------------------------------------------------------------------------
create or replace function public.velvet_bump_version_and_timestamp()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.version := coalesce(old.version, 1) + 1;
  else
    new.version := coalesce(new.version, 1);
  end if;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. CORE MEMBERS TABLE
-- ----------------------------------------------------------------------------
create table if not exists public.velvet_members (
  id uuid primary key default gen_random_uuid(),
  legacy_local_id bigint unique,
  member_id text,
  username text not null,
  email text,
  password_hash text not null,
  name text not null,
  role text not null default 'Temporary Member',
  member_type text,
  status text not null default 'Active',
  rating numeric not null default 0,
  monthly_salary numeric not null default 0,
  wallet_balance numeric not null default 0,
  avatar_url text,
  insta_url text,
  has_logged_in boolean not null default false,
  assistant_salary_access boolean not null default false,
  is_legacy_duplicate_id boolean not null default false,
  extra jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists velvet_members_username_uniq
  on public.velvet_members (lower(trim(username)));

-- Preserve existing legacy duplicate IDs (e.g., historic V-88, V-95) when
-- is_legacy_duplicate_id = true, while strictly preventing new conflicts.
create unique index if not exists velvet_members_active_member_id_uniq
  on public.velvet_members (upper(trim(member_id)))
  where member_id is not null and trim(member_id) <> '' and is_legacy_duplicate_id = false;

create index if not exists velvet_members_updated_idx
  on public.velvet_members (updated_at desc);

create index if not exists velvet_members_role_idx
  on public.velvet_members (role, status);

drop trigger if exists trg_velvet_members_version on public.velvet_members;
create trigger trg_velvet_members_version
  before insert or update on public.velvet_members
  for each row execute function public.velvet_bump_version_and_timestamp();

-- Safe public view omitting password_hash
create or replace view public.velvet_members_public as
select
  id, legacy_local_id, member_id, username, email, name, role, member_type,
  status, rating, monthly_salary, wallet_balance, avatar_url, insta_url,
  has_logged_in, assistant_salary_access, is_legacy_duplicate_id, extra,
  version, created_at, updated_at
from public.velvet_members;

-- ----------------------------------------------------------------------------
-- 3. ASSISTANT QUEEN & MANAGEMENT APPROVAL REQUESTS (UUID + IDEMPOTENCY)
-- ----------------------------------------------------------------------------
create table if not exists public.velvet_requests (
  request_id uuid primary key default gen_random_uuid(),
  legacy_local_id bigint unique,
  idempotency_key text unique,
  requester_uuid uuid references public.velvet_members(id) on delete set null,
  requester_legacy_id bigint,
  requester_name text not null,
  requester_member_id text,
  requester_role text,
  target_member_uuid uuid references public.velvet_members(id) on delete set null,
  target_member_legacy_id bigint,
  target_member_name text,
  target_member_id text,
  request_type text not null,
  title text,
  description text,
  request_reason text,
  payload jsonb not null default '{}'::jsonb,
  stage int not null default 1,
  next_approver text not null default 'Assistant Queens',
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by_uuid uuid references public.velvet_members(id) on delete set null,
  reviewed_by_name text,
  reviewed_at timestamptz,
  processing_result jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists velvet_requests_pending_inbox_idx
  on public.velvet_requests (status, next_approver, created_at desc);

create index if not exists velvet_requests_target_idx
  on public.velvet_requests (target_member_uuid, created_at desc);

create index if not exists velvet_requests_updated_idx
  on public.velvet_requests (updated_at desc);

drop trigger if exists trg_velvet_requests_version on public.velvet_requests;
create trigger trg_velvet_requests_version
  before insert or update on public.velvet_requests
  for each row execute function public.velvet_bump_version_and_timestamp();

-- ----------------------------------------------------------------------------
-- 4. IMMUTABLE AUDIT LOGS
-- ----------------------------------------------------------------------------
create table if not exists public.velvet_audit_logs (
  id uuid primary key default gen_random_uuid(),
  request_id uuid references public.velvet_requests(request_id) on delete set null,
  actor_uuid uuid,
  actor_name text,
  actor_role text,
  target_member_uuid uuid,
  action text not null,
  old_member_id text,
  new_member_id text,
  old_status text,
  new_status text,
  details jsonb not null default '{}'::jsonb,
  operation_result text not null default 'SUCCESS',
  created_at timestamptz not null default now()
);

create index if not exists velvet_audit_logs_created_idx
  on public.velvet_audit_logs (created_at desc);

create index if not exists velvet_audit_logs_request_idx
  on public.velvet_audit_logs (request_id, created_at desc);

-- ----------------------------------------------------------------------------
-- 5. SYSTEM SETTINGS, NOTICES, NOTIFICATIONS, ELECTIONS, MESSAGES, BMS, QUEENS
-- ----------------------------------------------------------------------------
create table if not exists public.velvet_system_settings (
  key text primary key,
  value_json jsonb not null default '{}'::jsonb,
  updated_by text,
  version bigint not null default 1,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_settings_version on public.velvet_system_settings;
create trigger trg_velvet_settings_version
  before insert or update on public.velvet_system_settings
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_notices (
  id uuid primary key default gen_random_uuid(),
  legacy_local_id text unique,
  title text,
  body text,
  audience text default 'ALL',
  author_name text,
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_notices_version on public.velvet_notices;
create trigger trg_velvet_notices_version
  before insert or update on public.velvet_notices
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_notifications (
  id uuid primary key default gen_random_uuid(),
  legacy_local_id text unique,
  target_member_uuid uuid,
  target_username text,
  title text,
  message text,
  kind text default 'info',
  is_read boolean not null default false,
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists velvet_notifications_updated_idx
  on public.velvet_notifications (updated_at desc);

drop trigger if exists trg_velvet_notifications_version on public.velvet_notifications;
create trigger trg_velvet_notifications_version
  before insert or update on public.velvet_notifications
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_elections (
  id text primary key,
  title text,
  status text default 'OPEN',
  candidates jsonb not null default '[]'::jsonb,
  votes jsonb not null default '{}'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_elections_version on public.velvet_elections;
create trigger trg_velvet_elections_version
  before insert or update on public.velvet_elections
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_complaints (
  id uuid primary key default gen_random_uuid(),
  legacy_local_id text unique,
  sender_name text,
  subject text,
  message text,
  status text default 'OPEN',
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_complaints_version on public.velvet_complaints;
create trigger trg_velvet_complaints_version
  before insert or update on public.velvet_complaints
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_mgmt_messages (
  id text primary key,
  sender_name text,
  sender_role text,
  body text,
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_mgmt_messages_version on public.velvet_mgmt_messages;
create trigger trg_velvet_mgmt_messages_version
  before insert or update on public.velvet_mgmt_messages
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_member_messages (
  id text primary key,
  sender_username text,
  recipient_username text,
  body text,
  payload jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_member_messages_version on public.velvet_member_messages;
create trigger trg_velvet_member_messages_version
  before insert or update on public.velvet_member_messages
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_bms_members (
  id text primary key,
  full_name text,
  current_id text,
  linked_member_uuid uuid,
  payload jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_bms_members_version on public.velvet_bms_members;
create trigger trg_velvet_bms_members_version
  before insert or update on public.velvet_bms_members
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_candidates (
  id text primary key,
  name text,
  status text default 'Pending',
  payload jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_candidates_version on public.velvet_candidates;
create trigger trg_velvet_candidates_version
  before insert or update on public.velvet_candidates
  for each row execute function public.velvet_bump_version_and_timestamp();

create table if not exists public.velvet_queens_eras (
  id text primary key,
  era_num int,
  title text,
  payload jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_velvet_queens_eras_version on public.velvet_queens_eras;
create trigger trg_velvet_queens_eras_version
  before insert or update on public.velvet_queens_eras
  for each row execute function public.velvet_bump_version_and_timestamp();

-- Generic incremental sync table for auxiliary IndexedDB stores (RosterTracker, Photos, etc.)
create table if not exists public.velvet_sync_records (
  record_uid text primary key,
  db_name text not null,
  store_name text not null,
  record_key text not null,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  updated_by text,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists velvet_sync_records_db_idx
  on public.velvet_sync_records (db_name, store_name, updated_at desc);

drop trigger if exists trg_velvet_sync_records_version on public.velvet_sync_records;
create trigger trg_velvet_sync_records_version
  before insert or update on public.velvet_sync_records
  for each row execute function public.velvet_bump_version_and_timestamp();

-- Server-issued opaque session tokens (hashed with SHA-256)
create table if not exists public.velvet_sessions (
  token_hash text primary key,
  member_uuid uuid not null references public.velvet_members(id) on delete cascade,
  username text not null,
  role text not null,
  expires_at timestamptz not null default (now() + interval '12 hours'),
  created_at timestamptz not null default now()
);

create index if not exists velvet_sessions_expires_idx
  on public.velvet_sessions (expires_at);

-- ----------------------------------------------------------------------------
-- 6. AUTHENTICATION & AUTHORIZATION HELPER FUNCTIONS
-- ----------------------------------------------------------------------------
create or replace function public.velvet_hash_token(p_token text)
returns text
language sql
immutable
as $$
  select encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

create or replace function public.velvet_resolve_session(p_session_token text)
returns public.velvet_members
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_sess public.velvet_sessions;
  v_member public.velvet_members;
begin
  if p_session_token is null or length(trim(p_session_token)) < 16 then
    return null;
  end if;
  v_hash := public.velvet_hash_token(trim(p_session_token));
  select * into v_sess
  from public.velvet_sessions
  where token_hash = v_hash and expires_at > now()
  limit 1;

  if not found then
    return null;
  end if;

  select * into v_member
  from public.velvet_members
  where id = v_sess.member_uuid
  limit 1;

  return v_member;
end;
$$;

create or replace function public.velvet_role_is_management(p_role text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_role, ''))) in (
    'super admin',
    'queen',
    'assistant queen',
    'elite member',
    'elite & recruiter',
    'official representative'
  );
$$;

create or replace function public.velvet_can_review_stage(
  p_member public.velvet_members,
  p_next_approver text
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_role text := lower(trim(coalesce(p_member.role, '')));
  v_target text := lower(trim(coalesce(p_next_approver, '')));
  v_uname text := lower(trim(coalesce(p_member.username, '')));
begin
  if p_member.id is null then
    return false;
  end if;
  if v_role = 'super admin' then
    return true;
  end if;
  if v_target = 'assistant queens' or v_target = 'assistant queen' then
    return v_role in ('assistant queen', 'queen', 'super admin');
  elsif v_target = 'jaat nia' or v_target = 'queen' then
    return v_role in ('queen', 'super admin') or v_uname = 'jaatnia';
  elsif v_target = 'elite member' then
    return v_role in ('elite member', 'elite & recruiter', 'queen', 'super admin');
  elsif v_target = 'ahtisham' then
    return v_role = 'super admin' or v_uname = 'ahtisham';
  else
    return v_role in ('queen', 'assistant queen', 'super admin');
  end if;
end;
$$;

create or replace function public.velvet_safe_member_json(p_m public.velvet_members)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_m.id,
    'legacy_local_id', p_m.legacy_local_id,
    'member_id', p_m.member_id,
    'username', p_m.username,
    'email', p_m.email,
    'name', p_m.name,
    'role', p_m.role,
    'member_type', p_m.member_type,
    'status', p_m.status,
    'rating', p_m.rating,
    'monthly_salary', p_m.monthly_salary,
    'wallet_balance', p_m.wallet_balance,
    'avatar_url', p_m.avatar_url,
    'insta_url', p_m.insta_url,
    'has_logged_in', p_m.has_logged_in,
    'assistant_salary_access', p_m.assistant_salary_access,
    'is_legacy_duplicate_id', p_m.is_legacy_duplicate_id,
    'extra', p_m.extra,
    'version', p_m.version,
    'created_at', p_m.created_at,
    'updated_at', p_m.updated_at
  );
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC: AUTH LOGIN & LOGOUT
-- ----------------------------------------------------------------------------
create or replace function public.velvet_auth_login(
  p_identifier text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_ident text := lower(trim(coalesce(p_identifier, '')));
  v_pass text := coalesce(p_password, '');
  v_m public.velvet_members;
  v_valid boolean := false;
  v_raw_token text;
  v_hash text;
begin
  if v_ident = '' or v_pass = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CREDENTIALS', 'message', 'Credentials required');
  end if;

  select * into v_m
  from public.velvet_members
  where lower(trim(username)) = v_ident
     or lower(trim(coalesce(email, ''))) = v_ident
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CREDENTIALS', 'message', 'Invalid username or password');
  end if;

  if v_m.password_hash like '$2a$%' or v_m.password_hash like '$2b$%' or v_m.password_hash like '$2y$%' then
    v_valid := (v_m.password_hash = crypt(v_pass, v_m.password_hash));
  else
    -- Legacy plaintext upgrade on verified match
    v_valid := (v_m.password_hash = v_pass);
    if v_valid then
      update public.velvet_members
      set password_hash = crypt(v_pass, gen_salt('bf'))
      where id = v_m.id;
    end if;
  end if;

  if not v_valid then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CREDENTIALS', 'message', 'Invalid username or password');
  end if;

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_hash := public.velvet_hash_token(v_raw_token);

  delete from public.velvet_sessions where expires_at < now();
  insert into public.velvet_sessions (token_hash, member_uuid, username, role, expires_at)
  values (v_hash, v_m.id, v_m.username, v_m.role, now() + interval '12 hours');

  if not v_m.has_logged_in then
    update public.velvet_members set has_logged_in = true where id = v_m.id returning * into v_m;
  end if;

  return jsonb_build_object(
    'ok', true,
    'session_token', v_raw_token,
    'user', public.velvet_safe_member_json(v_m)
  );
end;
$$;

create or replace function public.velvet_auth_logout(p_session_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_session_token is not null and length(trim(p_session_token)) > 0 then
    delete from public.velvet_sessions
    where token_hash = public.velvet_hash_token(trim(p_session_token));
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ----------------------------------------------------------------------------
-- 8. RPC: SUBMIT REQUEST WITH IDEMPOTENCY KEY & DUPLICATE PROTECTION
-- ----------------------------------------------------------------------------
create or replace function public.velvet_submit_request(
  p_session_token text,
  p_idempotency_key text,
  p_request_type text,
  p_target_member_uuid uuid default null,
  p_target_member_legacy_id bigint default null,
  p_target_member_name text default null,
  p_target_member_id text default null,
  p_payload jsonb default '{}'::jsonb,
  p_reason text default null,
  p_title text default null,
  p_description text default null,
  p_next_approver text default 'Assistant Queens',
  p_stage int default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor public.velvet_members;
  v_existing public.velvet_requests;
  v_target public.velvet_members;
  v_created public.velvet_requests;
  v_idem text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_target_uuid uuid := p_target_member_uuid;
  v_target_legacy bigint := p_target_member_legacy_id;
  v_new_member_id text;
begin
  v_actor := public.velvet_resolve_session(p_session_token);
  if v_actor.id is null then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED', 'message', 'Valid login session required');
  end if;

  if v_idem is null then
    v_idem := gen_random_uuid()::text;
  end if;

  -- Idempotency check: same client retry returns existing record without duplicating
  select * into v_existing
  from public.velvet_requests
  where idempotency_key = v_idem
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'request', to_jsonb(v_existing)
    );
  end if;

  -- Resolve target member if supplied by legacy_local_id or uuid
  if v_target_uuid is not null then
    select * into v_target from public.velvet_members where id = v_target_uuid limit 1;
  elsif v_target_legacy is not null then
    select * into v_target from public.velvet_members where legacy_local_id = v_target_legacy limit 1;
    if found then
      v_target_uuid := v_target.id;
    end if;
  end if;

  -- Early conflict check if request proposes a newMemberId
  v_new_member_id := nullif(trim(coalesce(p_payload->>'newMemberId', p_payload->>'memberId', '')), '');
  if v_new_member_id is not null and v_target.id is not null then
    if exists (
      select 1 from public.velvet_members
      where upper(trim(member_id)) = upper(v_new_member_id)
        and id <> v_target.id
    ) then
      return jsonb_build_object(
        'ok', false,
        'code', 'MEMBER_ID_CONFLICT',
        'message', format('Member ID %s is already assigned to another member.', v_new_member_id)
      );
    end if;
  end if;

  insert into public.velvet_requests (
    idempotency_key,
    requester_uuid,
    requester_legacy_id,
    requester_name,
    requester_member_id,
    requester_role,
    target_member_uuid,
    target_member_legacy_id,
    target_member_name,
    target_member_id,
    request_type,
    title,
    description,
    request_reason,
    payload,
    stage,
    next_approver,
    status
  ) values (
    v_idem,
    v_actor.id,
    v_actor.legacy_local_id,
    v_actor.name,
    v_actor.member_id,
    v_actor.role,
    v_target_uuid,
    coalesce(v_target.legacy_local_id, v_target_legacy),
    coalesce(p_target_member_name, v_target.name),
    coalesce(p_target_member_id, v_target.member_id),
    p_request_type,
    coalesce(p_title, p_request_type),
    p_description,
    p_reason,
    coalesce(p_payload, '{}'::jsonb),
    coalesce(p_stage, 1),
    coalesce(nullif(trim(p_next_approver), ''), 'Assistant Queens'),
    'PENDING'
  ) returning * into v_created;

  insert into public.velvet_audit_logs (
    request_id,
    actor_uuid,
    actor_name,
    actor_role,
    target_member_uuid,
    action,
    old_member_id,
    new_member_id,
    old_status,
    new_status,
    details,
    operation_result
  ) values (
    v_created.request_id,
    v_actor.id,
    v_actor.name,
    v_actor.role,
    v_created.target_member_uuid,
    'REQUEST_CREATED',
    v_created.target_member_id,
    v_new_member_id,
    null,
    'PENDING',
    jsonb_build_object(
      'request_type', v_created.request_type,
      'next_approver', v_created.next_approver,
      'idempotency_key', v_idem
    ),
    'SUCCESS'
  );

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'request', to_jsonb(v_created)
  );
exception
  when unique_violation then
    select * into v_existing from public.velvet_requests where idempotency_key = v_idem limit 1;
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'request', to_jsonb(v_existing)
    );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9. RPC: ATOMIC CONCURRENCY-SAFE REQUEST APPROVAL / REJECTION / FORWARD
--     Uses SELECT ... FOR UPDATE row lock + single ACID transaction covering:
--     1) Status guard (`status = 'PENDING'`)
--     2) Role authorization guard
--     3) Atomic Member ID / profile / salary / balance update + BMS mirror sync
--     4) Request status update + Audit Log + Notification insert
--     Rolls back completely if ANY step fails.
-- ----------------------------------------------------------------------------
create or replace function public.velvet_process_request(
  p_session_token text,
  p_request_id uuid,
  p_decision text,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor public.velvet_members;
  v_req public.velvet_requests;
  v_target public.velvet_members;
  v_sender public.velvet_members;
  v_decision text := upper(trim(coalesce(p_decision, '')));
  v_old_member_id text;
  v_new_member_id text;
  v_next_approver text;
  v_amount numeric;
  v_rate numeric := 100;
  v_updated_member public.velvet_members;
  v_final_req public.velvet_requests;
  v_payload jsonb;
begin
  v_actor := public.velvet_resolve_session(p_session_token);
  if v_actor.id is null then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED', 'message', 'Valid login session required');
  end if;

  if v_decision not in ('APPROVE', 'REJECT', 'FORWARD') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_DECISION', 'message', 'Decision must be APPROVE, REJECT, or FORWARD');
  end if;

  -- Row-level lock guarantees concurrent requests serialize here
  select * into v_req
  from public.velvet_requests
  where request_id = p_request_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Request not found');
  end if;

  -- Already decided guard: second concurrent Assistant Queen gets clean feedback
  if v_req.status <> 'PENDING' then
    insert into public.velvet_audit_logs (
      request_id, actor_uuid, actor_name, actor_role, target_member_uuid,
      action, old_status, new_status, details, operation_result
    ) values (
      v_req.request_id, v_actor.id, v_actor.name, v_actor.role, v_req.target_member_uuid,
      'REQUEST_ALREADY_PROCESSED', v_req.status, v_req.status,
      jsonb_build_object('attempted_decision', v_decision, 'originally_reviewed_by', v_req.reviewed_by_name),
      'BLOCKED_ALREADY_PROCESSED'
    );

    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_PROCESSED',
      'status', v_req.status,
      'reviewed_by', coalesce(v_req.reviewed_by_name, 'Another Reviewer'),
      'reviewed_at', v_req.reviewed_at,
      'message', format('Already processed (%s) by %s', v_req.status, coalesce(v_req.reviewed_by_name, 'another reviewer')),
      'request', to_jsonb(v_req)
    );
  end if;

  if p_expected_version is not null and v_req.version <> p_expected_version then
    return jsonb_build_object(
      'ok', false,
      'code', 'VERSION_CONFLICT',
      'message', 'Request was updated by another user. Refreshing latest state.',
      'request', to_jsonb(v_req)
    );
  end if;

  if not public.velvet_can_review_stage(v_actor, v_req.next_approver) then
    return jsonb_build_object(
      'ok', false,
      'code', 'FORBIDDEN',
      'message', format('Role %s is not authorized for stage %s', v_actor.role, v_req.next_approver)
    );
  end if;

  -- FORWARD workflow stage without committing final approval
  if v_decision = 'FORWARD' then
    if lower(trim(v_req.next_approver)) = 'jaat nia' then
      v_next_approver := 'Ahtisham';
    elsif lower(trim(v_req.next_approver)) = 'assistant queens' then
      v_next_approver := 'Jaat Nia';
    else
      v_next_approver := 'Ahtisham';
    end if;

    update public.velvet_requests
    set next_approver = v_next_approver,
        stage = v_req.stage + 1
    where request_id = v_req.request_id
    returning * into v_final_req;

    insert into public.velvet_audit_logs (
      request_id, actor_uuid, actor_name, actor_role, target_member_uuid,
      action, old_status, new_status, details, operation_result
    ) values (
      v_final_req.request_id, v_actor.id, v_actor.name, v_actor.role, v_final_req.target_member_uuid,
      'REQUEST_FORWARDED', 'PENDING', 'PENDING',
      jsonb_build_object('from_approver', v_req.next_approver, 'to_approver', v_next_approver),
      'SUCCESS'
    );

    return jsonb_build_object('ok', true, 'request', to_jsonb(v_final_req));
  end if;

  -- REJECT workflow
  if v_decision = 'REJECT' then
    update public.velvet_requests
    set status = 'REJECTED',
        reviewed_by_uuid = v_actor.id,
        reviewed_by_name = v_actor.name,
        reviewed_at = now(),
        processing_result = jsonb_build_object('decision', 'REJECTED', 'by', v_actor.name)
    where request_id = v_req.request_id
    returning * into v_final_req;

    insert into public.velvet_audit_logs (
      request_id, actor_uuid, actor_name, actor_role, target_member_uuid,
      action, old_member_id, old_status, new_status, details, operation_result
    ) values (
      v_final_req.request_id, v_actor.id, v_actor.name, v_actor.role, v_final_req.target_member_uuid,
      'REQUEST_REJECTED', v_final_req.target_member_id, 'PENDING', 'REJECTED',
      jsonb_build_object('request_type', v_final_req.request_type),
      'SUCCESS'
    );

    if v_final_req.requester_name is not null then
      insert into public.velvet_notifications (target_member_uuid, title, message, kind, payload)
      values (
        v_final_req.requester_uuid,
        'Request Rejected',
        format('%s was rejected by %s.', coalesce(v_final_req.title, v_final_req.request_type), v_actor.name),
        'warning',
        jsonb_build_object('request_id', v_final_req.request_id)
      );
    end if;

    return jsonb_build_object('ok', true, 'request', to_jsonb(v_final_req));
  end if;

  -- APPROVE workflow: Apply domain side effects INSIDE this atomic transaction
  v_payload := coalesce(v_req.payload, '{}'::jsonb);

  -- Resolve target member with FOR UPDATE lock when applicable
  if v_req.target_member_uuid is not null then
    select * into v_target from public.velvet_members where id = v_req.target_member_uuid for update;
  elsif v_req.target_member_legacy_id is not null then
    select * into v_target from public.velvet_members where legacy_local_id = v_req.target_member_legacy_id for update;
  elsif nullif(trim(coalesce(v_payload->>'targetUsername', '')), '') is not null then
    select * into v_target from public.velvet_members where lower(trim(username)) = lower(trim(v_payload->>'targetUsername')) for update;
  end if;

  v_old_member_id := v_target.member_id;

  -- 9A. Member ID / Edit Member Details requests (Atomic Member Update + Request Approval)
  if v_req.request_type in ('OFFICIAL_REP_MEMBER_ID', 'ASSISTANT_MEMBER_ID_REQUEST', 'EDIT_MEMBER_DETAILS') then
    if v_target.id is null then
      raise exception 'Target member not found for approval %', v_req.request_id;
    end if;

    v_new_member_id := nullif(trim(coalesce(v_payload->>'newMemberId', v_payload->>'memberId', v_target.member_id)), '');

    if v_new_member_id is not null and upper(trim(v_new_member_id)) <> upper(trim(coalesce(v_old_member_id, ''))) then
      if exists (
        select 1 from public.velvet_members
        where upper(trim(member_id)) = upper(trim(v_new_member_id))
          and id <> v_target.id
      ) then
        return jsonb_build_object(
          'ok', false,
          'code', 'MEMBER_ID_CONFLICT',
          'message', format('Member ID "%s" is already assigned to another member. Request not approved.', v_new_member_id)
        );
      end if;
    end if;

    update public.velvet_members
    set member_id = coalesce(v_new_member_id, member_id),
        is_legacy_duplicate_id = case
          when v_new_member_id is not null and upper(trim(v_new_member_id)) <> upper(trim(coalesce(v_old_member_id, '')))
          then false
          else is_legacy_duplicate_id
        end,
        name = coalesce(nullif(trim(v_payload->>'name'), ''), name),
        role = coalesce(nullif(trim(v_payload->>'role'), ''), role),
        status = coalesce(nullif(trim(v_payload->>'status'), ''), status),
        monthly_salary = case when v_payload ? 'monthlySalary' and (v_payload->>'monthlySalary') is not null
                              then (v_payload->>'monthlySalary')::numeric else monthly_salary end,
        rating = case when v_payload ? 'rating' and (v_payload->>'rating') is not null
                      then (v_payload->>'rating')::numeric else rating end,
        insta_url = coalesce(nullif(v_payload->>'instaUrl', ''), insta_url)
    where id = v_target.id
    returning * into v_updated_member;

    -- Keep Velvet BMS mirror synchronized if a BMS entry is linked to this member
    if v_new_member_id is not null then
      update public.velvet_bms_members
      set current_id = v_new_member_id,
          payload = jsonb_set(payload, '{currentId}', to_jsonb(v_new_member_id), true)
      where linked_member_uuid = v_target.id
         or (v_old_member_id is not null and upper(trim(coalesce(current_id, ''))) = upper(trim(v_old_member_id)));
    end if;

  -- 9B. Assistant Salary Edit / Elite Role & Status Edit
  elsif v_req.request_type in ('ASSISTANT_SALARY_EDIT', 'ELITE_EDIT_ROLE_STATUS') then
    if v_target.id is null then
      raise exception 'Target member not found for approval %', v_req.request_id;
    end if;

    update public.velvet_members
    set monthly_salary = case when v_payload ? 'newSalary' then (v_payload->>'newSalary')::numeric
                              when v_payload ? 'monthlySalary' then (v_payload->>'monthlySalary')::numeric
                              else monthly_salary end,
        role = coalesce(nullif(trim(coalesce(v_payload->>'newRole', v_payload->>'role')), ''), role),
        status = coalesce(nullif(trim(coalesce(v_payload->>'newStatus', v_payload->>'status')), ''), status)
    where id = v_target.id
    returning * into v_updated_member;

  -- 9C. Balance Share / Deduct / Currency Conversion
  elsif v_req.request_type in ('BALANCE_SHARE', 'ASSISTANT_BALANCE_SHARE') then
    if v_req.requester_uuid is not null then
      select * into v_sender from public.velvet_members where id = v_req.requester_uuid for update;
    end if;
    v_amount := coalesce((v_payload->>'amount')::numeric, 0);
    if v_amount <= 0 or v_target.id is null then
      raise exception 'Invalid balance transfer parameters';
    end if;
    if v_req.request_type = 'BALANCE_SHARE' and v_sender.id is not null then
      if v_sender.wallet_balance < v_amount then
        return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_BALANCE', 'message', 'Insufficient sender balance');
      end if;
      update public.velvet_members set wallet_balance = wallet_balance - v_amount where id = v_sender.id;
    end if;
    update public.velvet_members set wallet_balance = wallet_balance + v_amount where id = v_target.id returning * into v_updated_member;

  elsif v_req.request_type = 'ASSISTANT_BALANCE_DEDUCT' then
    v_amount := coalesce((v_payload->>'amount')::numeric, 0);
    if v_target.id is null or v_amount <= 0 then
      raise exception 'Invalid deduct parameters';
    end if;
    update public.velvet_members
    set wallet_balance = greatest(0, wallet_balance - v_amount)
    where id = v_target.id
    returning * into v_updated_member;

  elsif v_req.request_type = 'CURRENCY_CONVERSION' then
    v_amount := coalesce((v_payload->>'pointsAmount')::numeric, (v_payload->>'amount')::numeric, 0);
    v_rate := coalesce((v_payload->>'rate')::numeric, 100);
    if v_req.requester_uuid is not null and v_amount > 0 then
      select * into v_sender from public.velvet_members where id = v_req.requester_uuid for update;
      if v_sender.id is not null then
        update public.velvet_members
        set wallet_balance = greatest(0, wallet_balance - v_amount)
        where id = v_sender.id
        returning * into v_updated_member;
      end if;
    end if;
  end if;

  -- Mark request APPROVED inside same atomic transaction
  update public.velvet_requests
  set status = 'APPROVED',
      reviewed_by_uuid = v_actor.id,
      reviewed_by_name = v_actor.name,
      reviewed_at = now(),
      processing_result = jsonb_build_object(
        'decision', 'APPROVED',
        'by', v_actor.name,
        'old_member_id', v_old_member_id,
        'new_member_id', coalesce(v_updated_member.member_id, v_new_member_id)
      )
  where request_id = v_req.request_id
  returning * into v_final_req;

  -- Record immutable audit trail
  insert into public.velvet_audit_logs (
    request_id,
    actor_uuid,
    actor_name,
    actor_role,
    target_member_uuid,
    action,
    old_member_id,
    new_member_id,
    old_status,
    new_status,
    details,
    operation_result
  ) values (
    v_final_req.request_id,
    v_actor.id,
    v_actor.name,
    v_actor.role,
    coalesce(v_updated_member.id, v_final_req.target_member_uuid),
    case when v_new_member_id is not null and v_new_member_id is distinct from v_old_member_id
         then 'MEMBER_ID_CHANGED' else 'REQUEST_APPROVED' end,
    v_old_member_id,
    coalesce(v_updated_member.member_id, v_new_member_id),
    'PENDING',
    'APPROVED',
    jsonb_build_object(
      'request_type', v_final_req.request_type,
      'requester', v_final_req.requester_name,
      'payload', v_payload
    ),
    'COMMITTED'
  );

  -- Broadcast notification to affected member & requester
  insert into public.velvet_notifications (target_member_uuid, title, message, kind, payload)
  values (
    coalesce(v_updated_member.id, v_final_req.requester_uuid),
    case when v_new_member_id is not null and v_new_member_id is distinct from v_old_member_id
         then 'Member ID Updated' else 'Request Approved' end,
    case when v_new_member_id is not null and v_new_member_id is distinct from v_old_member_id
         then format('Member ID changed from %s to %s (approved by %s).',
                     coalesce(v_old_member_id, 'None'), v_new_member_id, v_actor.name)
         else format('%s approved by %s.', coalesce(v_final_req.title, v_final_req.request_type), v_actor.name)
    end,
    'success',
    jsonb_build_object(
      'request_id', v_final_req.request_id,
      'member_id', coalesce(v_updated_member.member_id, v_new_member_id)
    )
  );

  return jsonb_build_object(
    'ok', true,
    'request', to_jsonb(v_final_req),
    'member', case when v_updated_member.id is not null then public.velvet_safe_member_json(v_updated_member) else null end
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 10. RPC: DIRECT MEMBER UPDATE / ADD (WITH VERSION GUARD & AUDIT LOG)
-- ----------------------------------------------------------------------------
create or replace function public.velvet_upsert_member(
  p_session_token text,
  p_member jsonb,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor public.velvet_members;
  v_target public.velvet_members;
  v_out public.velvet_members;
  v_uuid uuid := nullif(trim(coalesce(p_member->>'id', '')), '')::uuid;
  v_legacy bigint := nullif(trim(coalesce(p_member->>'legacy_local_id', '')), '')::bigint;
  v_uname text := trim(coalesce(p_member->>'username', ''));
  v_new_mid text := nullif(trim(coalesce(p_member->>'member_id', p_member->>'memberId', '')), '');
  v_pass text := nullif(coalesce(p_member->>'password', ''), '');
  v_is_self boolean := false;
  v_old_mid text;
begin
  v_actor := public.velvet_resolve_session(p_session_token);
  if v_actor.id is null then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED', 'message', 'Valid login session required');
  end if;

  if v_uuid is not null then
    select * into v_target from public.velvet_members where id = v_uuid for update;
  elsif v_legacy is not null then
    select * into v_target from public.velvet_members where legacy_local_id = v_legacy for update;
  elsif v_uname <> '' then
    select * into v_target from public.velvet_members where lower(trim(username)) = lower(v_uname) for update;
  end if;

  if v_target.id is not null then
    v_is_self := (v_target.id = v_actor.id);
    if not v_is_self and not public.velvet_role_is_management(v_actor.role) then
      return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Insufficient permissions');
    end if;

    if p_expected_version is not null and v_target.version <> p_expected_version then
      return jsonb_build_object(
        'ok', false,
        'code', 'VERSION_CONFLICT',
        'message', 'Member record was updated on another device.',
        'member', public.velvet_safe_member_json(v_target)
      );
    end if;

    v_old_mid := v_target.member_id;
    if v_new_mid is not null and upper(v_new_mid) <> upper(coalesce(v_old_mid, '')) then
      if exists (
        select 1 from public.velvet_members
        where upper(trim(member_id)) = upper(v_new_mid) and id <> v_target.id
      ) then
        return jsonb_build_object(
          'ok', false,
          'code', 'MEMBER_ID_CONFLICT',
          'message', format('Member ID %s is already assigned to another member.', v_new_mid)
        );
      end if;
    end if;

    update public.velvet_members
    set member_id = case when p_member ? 'member_id' or p_member ? 'memberId' then v_new_mid else member_id end,
        is_legacy_duplicate_id = case
          when (p_member ? 'member_id' or p_member ? 'memberId') and v_new_mid is distinct from v_old_mid
          then false else is_legacy_duplicate_id end,
        name = coalesce(nullif(trim(p_member->>'name'), ''), name),
        email = case when p_member ? 'email' then p_member->>'email' else email end,
        role = case when public.velvet_role_is_management(v_actor.role) and (p_member ? 'role')
                    then coalesce(nullif(trim(p_member->>'role'), ''), role) else role end,
        status = case when public.velvet_role_is_management(v_actor.role) and (p_member ? 'status')
                      then coalesce(nullif(trim(p_member->>'status'), ''), status) else status end,
        member_type = case when p_member ? 'member_type' then p_member->>'member_type' else member_type end,
        rating = case when public.velvet_role_is_management(v_actor.role) and (p_member ? 'rating')
                      then coalesce((p_member->>'rating')::numeric, rating) else rating end,
        monthly_salary = case when public.velvet_role_is_management(v_actor.role) and (p_member ? 'monthly_salary' or p_member ? 'monthlySalary')
                              then coalesce((coalesce(p_member->>'monthly_salary', p_member->>'monthlySalary'))::numeric, monthly_salary)
                              else monthly_salary end,
        wallet_balance = case when public.velvet_role_is_management(v_actor.role) and (p_member ? 'wallet_balance' or p_member ? 'walletBalance')
                              then coalesce((coalesce(p_member->>'wallet_balance', p_member->>'walletBalance'))::numeric, wallet_balance)
                              else wallet_balance end,
        avatar_url = case when p_member ? 'avatar_url' or p_member ? 'avatarUrl'
                          then coalesce(p_member->>'avatar_url', p_member->>'avatarUrl') else avatar_url end,
        insta_url = case when p_member ? 'insta_url' or p_member ? 'instaUrl'
                         then coalesce(p_member->>'insta_url', p_member->>'instaUrl') else insta_url end,
        password_hash = case when v_pass is not null then crypt(v_pass, gen_salt('bf')) else password_hash end,
        extra = case when p_member ? 'extra' then coalesce(extra, '{}'::jsonb) || coalesce(p_member->'extra', '{}'::jsonb) else extra end
    where id = v_target.id
    returning * into v_out;

    insert into public.velvet_audit_logs (
      actor_uuid, actor_name, actor_role, target_member_uuid,
      action, old_member_id, new_member_id, details, operation_result
    ) values (
      v_actor.id, v_actor.name, v_actor.role, v_out.id,
      'MEMBER_UPDATED', v_old_mid, v_out.member_id,
      p_member - 'password', 'SUCCESS'
    );

    return jsonb_build_object('ok', true, 'member', public.velvet_safe_member_json(v_out));
  else
    if not public.velvet_role_is_management(v_actor.role) then
      return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only management can add members');
    end if;
    if v_uname = '' then
      return jsonb_build_object('ok', false, 'code', 'VALIDATION_ERROR', 'message', 'Username is required');
    end if;
    if v_new_mid is not null and exists (
      select 1 from public.velvet_members where upper(trim(member_id)) = upper(v_new_mid)
    ) then
      return jsonb_build_object('ok', false, 'code', 'MEMBER_ID_CONFLICT', 'message', format('Member ID %s already exists', v_new_mid));
    end if;

    insert into public.velvet_members (
      legacy_local_id, member_id, username, email, password_hash, name, role,
      member_type, status, rating, monthly_salary, wallet_balance, avatar_url, insta_url,
      assistant_salary_access, extra
    ) values (
      v_legacy,
      v_new_mid,
      v_uname,
      p_member->>'email',
      crypt(coalesce(v_pass, '123'), gen_salt('bf')),
      coalesce(nullif(trim(p_member->>'name'), ''), v_uname),
      coalesce(nullif(trim(p_member->>'role'), ''), 'Temporary Member'),
      p_member->>'member_type',
      coalesce(nullif(trim(p_member->>'status'), ''), 'Active'),
      coalesce((p_member->>'rating')::numeric, 0),
      coalesce((coalesce(p_member->>'monthly_salary', p_member->>'monthlySalary'))::numeric, 0),
      coalesce((coalesce(p_member->>'wallet_balance', p_member->>'walletBalance'))::numeric, 0),
      coalesce(p_member->>'avatar_url', p_member->>'avatarUrl'),
      coalesce(p_member->>'insta_url', p_member->>'instaUrl'),
      coalesce((p_member->>'assistant_salary_access')::boolean, false),
      coalesce(p_member->'extra', '{}'::jsonb)
    ) returning * into v_out;

    insert into public.velvet_audit_logs (
      actor_uuid, actor_name, actor_role, target_member_uuid,
      action, new_member_id, details, operation_result
    ) values (
      v_actor.id, v_actor.name, v_actor.role, v_out.id,
      'MEMBER_CREATED', v_out.member_id,
      jsonb_build_object('username', v_out.username, 'role', v_out.role), 'SUCCESS'
    );

    return jsonb_build_object('ok', true, 'member', public.velvet_safe_member_json(v_out));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 11. RPC: INCREMENTAL REALTIME RECORD SYNC FOR PORTAL AUXILIARY TABLES
-- ----------------------------------------------------------------------------
create or replace function public.velvet_sync_record_upsert(
  p_session_token text,
  p_db_name text,
  p_store_name text,
  p_record_key text,
  p_data jsonb,
  p_deleted boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor public.velvet_members;
  v_uid text := p_db_name || '::' || p_store_name || '::' || p_record_key;
  v_rec public.velvet_sync_records;
begin
  v_actor := public.velvet_resolve_session(p_session_token);
  -- Public apply submissions may write solely to VelvetPortalDB::candidates
  if v_actor.id is null and not (p_db_name = 'VelvetPortalDB' and p_store_name = 'candidates' and p_deleted = false) then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED', 'message', 'Valid login session required');
  end if;

  insert into public.velvet_sync_records (record_uid, db_name, store_name, record_key, data, deleted, updated_by)
  values (v_uid, p_db_name, p_store_name, p_record_key, coalesce(p_data, '{}'::jsonb), coalesce(p_deleted, false), coalesce(v_actor.name, 'public-applicant'))
  on conflict (record_uid) do update
    set data = excluded.data,
        deleted = excluded.deleted,
        updated_by = excluded.updated_by
  returning * into v_rec;

  return jsonb_build_object('ok', true, 'record', to_jsonb(v_rec));
end;
$$;

-- ----------------------------------------------------------------------------
-- 12. RPC: SYSTEM SETTING UPSERT (BRANDING, LOGO, NOTICE, CONVERSION RATE)
-- ----------------------------------------------------------------------------
create or replace function public.velvet_update_setting(
  p_session_token text,
  p_key text,
  p_value jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor public.velvet_members;
  v_row public.velvet_system_settings;
begin
  v_actor := public.velvet_resolve_session(p_session_token);
  if v_actor.id is null or not public.velvet_role_is_management(v_actor.role) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Management role required');
  end if;

  insert into public.velvet_system_settings (key, value_json, updated_by)
  values (p_key, coalesce(p_value, '{}'::jsonb), v_actor.name)
  on conflict (key) do update
    set value_json = excluded.value_json,
        updated_by = excluded.updated_by
  returning * into v_row;

  return jsonb_build_object('ok', true, 'setting', to_jsonb(v_row));
end;
$$;

-- ----------------------------------------------------------------------------
-- 13. HARDENED ROW LEVEL SECURITY (RLS) & REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
alter table public.velvet_members enable row level security;
alter table public.velvet_requests enable row level security;
alter table public.velvet_audit_logs enable row level security;
alter table public.velvet_system_settings enable row level security;
alter table public.velvet_notices enable row level security;
alter table public.velvet_notifications enable row level security;
alter table public.velvet_elections enable row level security;
alter table public.velvet_complaints enable row level security;
alter table public.velvet_mgmt_messages enable row level security;
alter table public.velvet_member_messages enable row level security;
alter table public.velvet_bms_members enable row level security;
alter table public.velvet_candidates enable row level security;
alter table public.velvet_queens_eras enable row level security;
alter table public.velvet_sync_records enable row level security;
alter table public.velvet_sessions enable row level security;

-- Column-level restriction: NEVER allow anon/authenticated to select password_hash
revoke all on public.velvet_members from anon, authenticated;
grant select (
  id, legacy_local_id, member_id, username, email, name, role, member_type,
  status, rating, monthly_salary, wallet_balance, avatar_url, insta_url,
  has_logged_in, assistant_salary_access, is_legacy_duplicate_id, extra,
  version, created_at, updated_at
) on public.velvet_members to anon, authenticated;

grant select on public.velvet_members_public to anon, authenticated;

-- Read-only RLS policies for synced real-time tables; mutations go through SECURITY DEFINER RPCs
drop policy if exists velvet_members_select_policy on public.velvet_members;
create policy velvet_members_select_policy on public.velvet_members for select to anon, authenticated using (true);

drop policy if exists velvet_requests_select_policy on public.velvet_requests;
create policy velvet_requests_select_policy on public.velvet_requests for select to anon, authenticated using (true);

drop policy if exists velvet_audit_select_policy on public.velvet_audit_logs;
create policy velvet_audit_select_policy on public.velvet_audit_logs for select to anon, authenticated using (true);

drop policy if exists velvet_settings_select_policy on public.velvet_system_settings;
create policy velvet_settings_select_policy on public.velvet_system_settings for select to anon, authenticated using (true);

drop policy if exists velvet_notices_select_policy on public.velvet_notices;
create policy velvet_notices_select_policy on public.velvet_notices for select to anon, authenticated using (true);

drop policy if exists velvet_notifications_select_policy on public.velvet_notifications;
create policy velvet_notifications_select_policy on public.velvet_notifications for select to anon, authenticated using (true);

drop policy if exists velvet_elections_select_policy on public.velvet_elections;
create policy velvet_elections_select_policy on public.velvet_elections for select to anon, authenticated using (true);

drop policy if exists velvet_complaints_select_policy on public.velvet_complaints;
create policy velvet_complaints_select_policy on public.velvet_complaints for select to anon, authenticated using (true);

drop policy if exists velvet_mgmt_messages_select_policy on public.velvet_mgmt_messages;
create policy velvet_mgmt_messages_select_policy on public.velvet_mgmt_messages for select to anon, authenticated using (true);

drop policy if exists velvet_member_messages_select_policy on public.velvet_member_messages;
create policy velvet_member_messages_select_policy on public.velvet_member_messages for select to anon, authenticated using (true);

drop policy if exists velvet_bms_select_policy on public.velvet_bms_members;
create policy velvet_bms_select_policy on public.velvet_bms_members for select to anon, authenticated using (true);

drop policy if exists velvet_candidates_select_policy on public.velvet_candidates;
create policy velvet_candidates_select_policy on public.velvet_candidates for select to anon, authenticated using (true);

drop policy if exists velvet_queens_select_policy on public.velvet_queens_eras;
create policy velvet_queens_select_policy on public.velvet_queens_eras for select to anon, authenticated using (true);

drop policy if exists velvet_sync_records_select_policy on public.velvet_sync_records;
create policy velvet_sync_records_select_policy on public.velvet_sync_records for select to anon, authenticated using (true);

-- Sessions table stays private (only resolved inside SECURITY DEFINER functions)
revoke all on public.velvet_sessions from anon, authenticated;

-- Legacy velvet_kv kept readable & backward-compatibly writable if still migrating
alter table public.velvet_kv enable row level security;
drop policy if exists velvet_kv_read on public.velvet_kv;
create policy velvet_kv_read on public.velvet_kv for select to anon, authenticated using (true);
drop policy if exists velvet_kv_write on public.velvet_kv;
create policy velvet_kv_write on public.velvet_kv for all to anon, authenticated using (true) with check (true);

-- Execute permissions on RPCs
grant execute on function public.velvet_auth_login(text, text) to anon, authenticated;
grant execute on function public.velvet_auth_logout(text) to anon, authenticated;
grant execute on function public.velvet_submit_request(text, text, text, uuid, bigint, text, text, jsonb, text, text, text, text, int) to anon, authenticated;
grant execute on function public.velvet_process_request(text, uuid, text, bigint) to anon, authenticated;
grant execute on function public.velvet_upsert_member(text, jsonb, bigint) to anon, authenticated;
grant execute on function public.velvet_sync_record_upsert(text, text, text, text, jsonb, boolean) to anon, authenticated;
grant execute on function public.velvet_update_setting(text, text, jsonb) to anon, authenticated;

-- Enable REPLICA IDENTITY FULL + Supabase Realtime publication for live sync
alter table public.velvet_members replica identity full;
alter table public.velvet_requests replica identity full;
alter table public.velvet_audit_logs replica identity full;
alter table public.velvet_system_settings replica identity full;
alter table public.velvet_notices replica identity full;
alter table public.velvet_notifications replica identity full;
alter table public.velvet_elections replica identity full;
alter table public.velvet_complaints replica identity full;
alter table public.velvet_mgmt_messages replica identity full;
alter table public.velvet_member_messages replica identity full;
alter table public.velvet_bms_members replica identity full;
alter table public.velvet_candidates replica identity full;
alter table public.velvet_queens_eras replica identity full;
alter table public.velvet_sync_records replica identity full;

do $$
declare
  tbl text;
  tables text[] := array[
    'velvet_members',
    'velvet_requests',
    'velvet_audit_logs',
    'velvet_system_settings',
    'velvet_notices',
    'velvet_notifications',
    'velvet_elections',
    'velvet_complaints',
    'velvet_mgmt_messages',
    'velvet_member_messages',
    'velvet_bms_members',
    'velvet_candidates',
    'velvet_queens_eras',
    'velvet_sync_records',
    'velvet_kv'
  ];
begin
  foreach tbl in array tables loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then
      null;
    end;
  end loop;
end $$;

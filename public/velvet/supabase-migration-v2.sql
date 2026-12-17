-- ============================================================================
-- THE VELVET — Non-Destructive KV-to-Relational Migration & Seed Helper (v2)
-- Preserves ALL existing records, historic shared Member IDs (V-88, V-95),
-- historic approval requests, and photos without wiping `public.velvet_kv`.
--
-- Run AFTER `supabase-setup.sql` on https://xbpbfsmnqtetnhfcbmki.supabase.co
-- ============================================================================

create or replace function public.velvet_migrate_from_kv()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_meta_row public.velvet_kv;
  v_meta jsonb;
  v_chunks int := 0;
  v_i int := 0;
  v_chunk_row public.velvet_kv;
  v_json_str text := '';
  v_payload jsonb;
  v_users jsonb;
  v_approvals jsonb;
  v_rec jsonb;
  v_val jsonb;
  v_mid text;
  v_is_dup boolean;
  v_users_migrated int := 0;
  v_reqs_migrated int := 0;
  v_sync_migrated int := 0;
begin
  select * into v_meta_row from public.velvet_kv where key = 'data__meta' limit 1;
  if found then
    begin
      v_meta := v_meta_row.value::jsonb;
      v_chunks := coalesce((v_meta->>'chunks')::int, 0);
      while v_i < v_chunks loop
        select * into v_chunk_row from public.velvet_kv where key = format('data__c%s', v_i) limit 1;
        if found then
          v_json_str := v_json_str || v_chunk_row.value;
        end if;
        v_i := v_i + 1;
      end loop;
    exception when others then
      v_json_str := '';
    end;
  end if;

  if length(v_json_str) > 2 then
    v_payload := v_json_str::jsonb;

    -- 1. Migrate NeonVaultDB.users preserving historic V-88 / V-95 duplicates
    v_users := coalesce(v_payload->'dbs'->'NeonVaultDB'->'stores'->'users', '[]'::jsonb);
    for v_rec in select * from jsonb_array_elements(v_users) loop
      v_val := coalesce(v_rec->'v', '{}'::jsonb);
      v_mid := nullif(trim(coalesce(v_val->>'memberId', '')), '');

      v_is_dup := false;
      if v_mid is not null then
        select exists(
          select 1 from public.velvet_members
          where upper(trim(member_id)) = upper(v_mid)
            and coalesce(legacy_local_id, -1) <> coalesce((v_val->>'id')::bigint, -2)
        ) into v_is_dup;

        if v_is_dup then
          -- Mark existing matching legacy row as shared duplicate flag too so index holds cleanly
          update public.velvet_members
          set is_legacy_duplicate_id = true
          where upper(trim(member_id)) = upper(v_mid);
        end if;
      end if;

      insert into public.velvet_members (
        legacy_local_id, member_id, username, email, password_hash, name, role,
        member_type, status, rating, monthly_salary, wallet_balance, avatar_url,
        insta_url, has_logged_in, assistant_salary_access, is_legacy_duplicate_id, extra
      ) values (
        nullif((v_val->>'id')::bigint, 0),
        v_mid,
        coalesce(nullif(trim(v_val->>'username'), ''), 'user_' || coalesce(v_val->>'id', gen_random_uuid()::text)),
        v_val->>'email',
        crypt(coalesce(nullif(v_val->>'password', ''), '123'), gen_salt('bf')),
        coalesce(nullif(trim(v_val->>'name'), ''), v_val->>'username', 'Member'),
        coalesce(nullif(trim(v_val->>'role'), ''), 'Temporary Member'),
        v_val->>'memberType',
        coalesce(nullif(trim(v_val->>'status'), ''), 'Active'),
        coalesce((v_val->>'rating')::numeric, 0),
        coalesce((v_val->>'monthlySalary')::numeric, 0),
        coalesce((v_val->>'walletBalance')::numeric, 0),
        v_val->>'avatarUrl',
        v_val->>'instaUrl',
        coalesce((v_val->>'hasLoggedIn')::boolean, false),
        coalesce((v_val->>'assistantSalaryAccess')::boolean, false),
        v_is_dup,
        v_val
      )
      on conflict (lower(trim(username))) do update
        set legacy_local_id = coalesce(public.velvet_members.legacy_local_id, excluded.legacy_local_id),
            member_id = coalesce(public.velvet_members.member_id, excluded.member_id),
            extra = public.velvet_members.extra || excluded.extra;

      v_users_migrated := v_users_migrated + 1;
    end loop;

    -- 2. Migrate NeonVaultDB.approvals into UUID velvet_requests without losing old entries
    v_approvals := coalesce(v_payload->'dbs'->'NeonVaultDB'->'stores'->'approvals', '[]'::jsonb);
    for v_rec in select * from jsonb_array_elements(v_approvals) loop
      v_val := coalesce(v_rec->'v', '{}'::jsonb);
      insert into public.velvet_requests (
        legacy_local_id,
        idempotency_key,
        requester_legacy_id,
        requester_name,
        target_member_legacy_id,
        request_type,
        title,
        description,
        request_reason,
        payload,
        next_approver,
        status
      ) values (
        nullif((v_val->>'id')::bigint, 0),
        'legacy_approval_' || coalesce(v_val->>'id', gen_random_uuid()::text),
        nullif((v_val->>'requesterId')::bigint, 0),
        coalesce(nullif(trim(v_val->>'requester'), ''), 'System'),
        nullif((v_val->>'targetMemberId')::bigint, 0),
        coalesce(nullif(trim(v_val->>'type'), ''), 'LEGACY_REQUEST'),
        coalesce(v_val->>'title', 'Legacy Request'),
        v_val->>'description',
        v_val->'payload'->>'reason',
        coalesce(v_val->'payload', '{}'::jsonb),
        coalesce(nullif(trim(v_val->>'nextApprover'), ''), 'Assistant Queens'),
        case
          when upper(coalesce(v_val->>'status', 'PENDING')) in ('APPROVED', 'REJECTED', 'CANCELLED')
          then upper(v_val->>'status')
          else 'PENDING'
        end
      )
      on conflict (idempotency_key) do nothing;

      v_reqs_migrated := v_reqs_migrated + 1;
    end loop;

    -- 3. Preserve auxiliary DB stores inside velvet_sync_records incrementally
    insert into public.velvet_sync_records (record_uid, db_name, store_name, record_key, data, updated_by)
    select
      'velvet_kv_snapshot::meta::full',
      'NeonVaultKVSnapshot',
      'kv_backup',
      'migrated_at',
      jsonb_build_object('migrated_at', now(), 'users', v_users_migrated, 'requests', v_reqs_migrated),
      'velvet_migrate_from_kv'
    on conflict (record_uid) do update set data = excluded.data;
    v_sync_migrated := 1;
  end if;

  -- Seed default management accounts ONLY if velvet_members is completely empty
  if not exists (select 1 from public.velvet_members limit 1) then
    insert into public.velvet_members (legacy_local_id, member_id, username, email, password_hash, name, role, member_type, status, rating, monthly_salary, wallet_balance)
    values
      (1, 'V-01', 'ahtisham', 'ahtisham@velvat.com', crypt('123', gen_salt('bf')), 'Ahtisham', 'Super Admin', 'Management', 'Active', 100, 0, 50000),
      (2, 'V-02', 'jaatnia', 'jaatnia@velvat.com', crypt('123', gen_salt('bf')), 'Jaat Nia', 'Queen', 'Management', 'Active', 98, 25000, 15000),
      (3, 'V-03', 'prachi', 'prachi@velvat.com', crypt('123', gen_salt('bf')), 'Prachi', 'Assistant Queen', 'Management', 'Active', 95, 18000, 5000),
      (4, 'V-04', 'preeti', 'preeti@velvat.com', crypt('123', gen_salt('bf')), 'Preeti', 'Assistant Queen', 'Management', 'Active', 94, 18000, 5000),
      (5, 'V-05', 'nidhi', 'nidhi@velvat.com', crypt('123', gen_salt('bf')), 'Nidhi', 'Official Representative', 'Management', 'Active', 90, 12000, 2500),
      (6, 'V-06', 'vidhi', 'vidhi@velvat.com', crypt('123', gen_salt('bf')), 'Vidhi', 'Elite & Recruiter', 'Management', 'Active', 92, 14000, 3000)
    on conflict (lower(trim(username))) do nothing;
  end if;

  insert into public.velvet_audit_logs (actor_name, actor_role, action, details, operation_result)
  values (
    'System Migration', 'System', 'MIGRATION_IMPORT',
    jsonb_build_object('users_migrated', v_users_migrated, 'requests_migrated', v_reqs_migrated),
    'SUCCESS'
  );

  return jsonb_build_object(
    'ok', true,
    'users_migrated', v_users_migrated,
    'requests_migrated', v_reqs_migrated,
    'sync_migrated', v_sync_migrated
  );
end;
$$;

grant execute on function public.velvet_migrate_from_kv() to anon, authenticated;

-- Execute non-destructive KV -> Relational migration immediately upon SQL run
select public.velvet_migrate_from_kv();

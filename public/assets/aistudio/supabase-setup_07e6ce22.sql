-- ============================================================
-- THE VELVET — Supabase setup (EK DAFA chalana hai)
-- Supabase Dashboard → SQL Editor → New query → paste → Run
-- ============================================================

create table if not exists public.velvet_kv (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

alter table public.velvet_kv enable row level security;

-- Dobara chalane par errors na aayen
drop policy if exists "velvet read"   on public.velvet_kv;
drop policy if exists "velvet insert" on public.velvet_kv;
drop policy if exists "velvet update" on public.velvet_kv;

-- Sirf Velvet ke apne keys (data__* aur media__*) allowed hain; delete kisi ko nahi.
create policy "velvet read"   on public.velvet_kv for select to anon, authenticated
  using (key ~ '^(data|media)__');
create policy "velvet insert" on public.velvet_kv for insert to anon, authenticated
  with check (key ~ '^(data|media)__' and length(value) <= 3000000);
create policy "velvet update" on public.velvet_kv for update to anon, authenticated
  using (key ~ '^(data|media)__')
  with check (key ~ '^(data|media)__' and length(value) <= 3000000);

grant select, insert, update on public.velvet_kv to anon, authenticated;

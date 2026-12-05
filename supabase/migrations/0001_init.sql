-- Saltmarsh DM: generic per-user record store used by js/store.js.
-- One row per object for array collections (npcs, privateSpells, presets: id = object.id) and a single row
-- with id = 'all' for object collections (notes, prefs). Deletions are soft (deleted = true) so other devices
-- learn about them during sync.
--
-- Run once in the Supabase SQL editor (or `supabase db push`). Safe to re-run.

create table if not exists public.dm_records (
  owner      uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  collection text        not null,
  id         text        not null,
  data       jsonb,
  updated_at timestamptz not null default now(),
  deleted    boolean     not null default false,
  primary key (owner, collection, id)
);

comment on table public.dm_records is 'Saltmarsh DM app data (NPCs, private spells, notes, presets, prefs). Private per user via RLS.';

create index if not exists dm_records_owner_collection_idx on public.dm_records (owner, collection);

-- Bump updated_at on every update (inserts use the column default).
create or replace function public.dm_records_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists dm_records_touch on public.dm_records;
create trigger dm_records_touch
  before update on public.dm_records
  for each row execute function public.dm_records_touch();

-- Row Level Security: each user sees and changes only their own rows.
alter table public.dm_records enable row level security;

drop policy if exists "dm_records select own" on public.dm_records;
drop policy if exists "dm_records insert own" on public.dm_records;
drop policy if exists "dm_records update own" on public.dm_records;
drop policy if exists "dm_records delete own" on public.dm_records;

create policy "dm_records select own" on public.dm_records
  for select to authenticated using ((select auth.uid()) = owner);
create policy "dm_records insert own" on public.dm_records
  for insert to authenticated with check ((select auth.uid()) = owner);
create policy "dm_records update own" on public.dm_records
  for update to authenticated using ((select auth.uid()) = owner) with check ((select auth.uid()) = owner);
create policy "dm_records delete own" on public.dm_records
  for delete to authenticated using ((select auth.uid()) = owner);

-- No access at all for anonymous visitors.
revoke all on public.dm_records from anon;
grant select, insert, update, delete on public.dm_records to authenticated;

-- Live updates between devices (Supabase Realtime respects the RLS policies above).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_records'
  ) then
    alter publication supabase_realtime add table public.dm_records;
  end if;
end;
$$;

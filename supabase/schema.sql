-- Shared letters, member roles, and private image storage for Cartas Valepm.
-- Existing anniversary tables and their policies are intentionally untouched.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table if not exists public.orbit_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'partner')),
  joined_at timestamptz not null default now()
);
alter table public.orbit_members enable row level security;
grant select on public.orbit_members to authenticated;
revoke insert, update, delete on public.orbit_members from anon, authenticated;

create table if not exists private.orbit_allowed_emails (
  email text primary key check (email = lower(btrim(email))),
  role text not null check (role in ('admin', 'partner')),
  created_at timestamptz not null default now()
);
revoke all on private.orbit_allowed_emails from public, anon, authenticated;

-- The administrator account is allowed to sign up and manage partner access.
insert into private.orbit_allowed_emails (email, role)
values ('samuelt5387@gmail.com', 'admin')
on conflict (email) do update set role = excluded.role;

create or replace function private.orbit_is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.orbit_members m
    where m.user_id = (select auth.uid()) and m.role = 'admin'
  );
$$;

create or replace function private.orbit_is_member()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.orbit_members m
    where m.user_id = (select auth.uid())
  );
$$;

revoke all on function private.orbit_is_admin() from public, anon;
revoke all on function private.orbit_is_member() from public, anon;
grant execute on function private.orbit_is_admin() to authenticated;
grant execute on function private.orbit_is_member() to authenticated;

create or replace function private.attach_orbit_member()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.orbit_members (user_id, role)
  select new.id, allowed.role
  from private.orbit_allowed_emails allowed
  where allowed.email = lower(btrim(new.email))
  on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke all on function private.attach_orbit_member() from public, anon, authenticated;
drop trigger if exists orbit_member_on_auth_user_created on auth.users;
create trigger orbit_member_on_auth_user_created
after insert on auth.users
for each row execute function private.attach_orbit_member();

create or replace function public.orbit_member_role()
returns text
language sql stable security definer
set search_path = ''
as $$
  select m.role from public.orbit_members m
  where m.user_id = (select auth.uid())
  limit 1;
$$;
revoke all on function public.orbit_member_role() from public, anon;
grant execute on function public.orbit_member_role() to authenticated;

create table if not exists public.orbit_cards (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  note text not null check (char_length(btrim(note)) between 1 and 1200),
  tag text not null default 'Recuerdo' check (char_length(btrim(tag)) between 1 and 24),
  color text not null default '#d9b38c' check (color ~ '^#[0-9a-fA-F]{6}$'),
  body_type text not null default 'moon' check (body_type in ('moon', 'star')),
  image_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.orbit_cards
  add column if not exists body_type text not null default 'moon' check (body_type in ('moon', 'star'));
alter table public.orbit_cards enable row level security;
grant select, insert, update, delete on public.orbit_cards to authenticated;
revoke all on public.orbit_cards from anon;

drop policy if exists orbit_members_read_self_or_admin on public.orbit_members;
create policy orbit_members_read_self_or_admin on public.orbit_members
for select to authenticated
using (user_id = (select auth.uid()) or (select private.orbit_is_admin()));

drop policy if exists orbit_cards_read_shared_members on public.orbit_cards;
create policy orbit_cards_read_shared_members on public.orbit_cards
for select to authenticated
using ((select private.orbit_is_member()));

drop policy if exists orbit_cards_insert_as_self on public.orbit_cards;
create policy orbit_cards_insert_as_self on public.orbit_cards
for insert to authenticated
with check ((select private.orbit_is_member()) and author_id = (select auth.uid()));

drop policy if exists orbit_cards_update_own_or_admin on public.orbit_cards;
create policy orbit_cards_update_own_or_admin on public.orbit_cards
for update to authenticated
using (author_id = (select auth.uid()) or (select private.orbit_is_admin()))
with check (author_id = (select auth.uid()) or (select private.orbit_is_admin()));

drop policy if exists orbit_cards_delete_own_or_admin on public.orbit_cards;
create policy orbit_cards_delete_own_or_admin on public.orbit_cards
for delete to authenticated
using (author_id = (select auth.uid()) or (select private.orbit_is_admin()));

create or replace function public.orbit_invite_partner(target_email text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(target_email));
  existing_user_id uuid;
begin
  if not exists (
    select 1 from public.orbit_members m
    where m.user_id = (select auth.uid()) and m.role = 'admin'
  ) then
    raise exception 'Solo la cuenta administradora puede habilitar un correo.' using errcode = '42501';
  end if;
  if normalized_email is null or length(normalized_email) > 254 or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Escribe un correo válido.' using errcode = '22023';
  end if;
  if exists (
    select 1 from private.orbit_allowed_emails a
    where a.email = normalized_email and a.role = 'admin'
  ) then
    raise exception 'Ese correo está reservado para administración.' using errcode = '22023';
  end if;
  insert into private.orbit_allowed_emails (email, role)
  values (normalized_email, 'partner')
  on conflict (email) do update set role = 'partner';

  select u.id into existing_user_id from auth.users u
  where lower(btrim(u.email)) = normalized_email
  limit 1;
  if existing_user_id is not null then
    insert into public.orbit_members (user_id, role)
    values (existing_user_id, 'partner')
    on conflict (user_id) do nothing;
  end if;
  return true;
end;
$$;
revoke all on function public.orbit_invite_partner(text) from public, anon;
grant execute on function public.orbit_invite_partner(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('orbit-letters', 'orbit-letters', false, 52428800, array['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','video/webm'])
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists orbit_letter_images_read_members on storage.objects;
create policy orbit_letter_images_read_members on storage.objects
for select to authenticated
using (bucket_id = 'orbit-letters' and (select private.orbit_is_member()));

drop policy if exists orbit_letter_images_upload_own_folder on storage.objects;
create policy orbit_letter_images_upload_own_folder on storage.objects
for insert to authenticated
with check (
  bucket_id = 'orbit-letters'
  and (select private.orbit_is_member())
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists orbit_letter_images_update_own_or_admin on storage.objects;
create policy orbit_letter_images_update_own_or_admin on storage.objects
for update to authenticated
using (
  bucket_id = 'orbit-letters'
  and ((storage.foldername(name))[1] = (select auth.uid())::text or (select private.orbit_is_admin()))
)
with check (bucket_id = 'orbit-letters' and (select private.orbit_is_member()));

drop policy if exists orbit_letter_images_delete_own_or_admin on storage.objects;
create policy orbit_letter_images_delete_own_or_admin on storage.objects
for delete to authenticated
using (
  bucket_id = 'orbit-letters'
  and ((storage.foldername(name))[1] = (select auth.uid())::text or (select private.orbit_is_admin()))
);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orbit_cards'
     ) then
    alter publication supabase_realtime add table public.orbit_cards;
  end if;
end;
$$;

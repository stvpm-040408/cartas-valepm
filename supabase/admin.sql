-- Herramientas de administración para la Órbita de afecto.
-- Cómo usarlo: Supabase → SQL Editor → New query → pega TODO este archivo → Run.
-- Se puede ejecutar más de una vez sin problema. No borra cartas ni cuentas.

-- 1) Lugar de cada carta en el cielo, elegido o movido a mano por la persona administradora.
--    null = reparto automático. Ejemplos: {"zone":"belt"} · {"zone":"near","u":0.4,"phase":1.2}
--    · {"zone":"constellation","pos":[310,40,-120]}
alter table public.orbit_cards add column if not exists placement jsonb;
alter table public.orbit_cards drop constraint if exists orbit_cards_placement_shape;
alter table public.orbit_cards add constraint orbit_cards_placement_shape check (
  placement is null or (
    jsonb_typeof(placement) = 'object'
    and pg_column_size(placement) < 600
    and coalesce(placement->>'zone', 'near') in ('near', 'belt', 'constellation')
  )
);

-- Solo la persona administradora puede cambiar el lugar o la fecha de una carta.
-- Si la otra cuenta lo intenta, el cambio se ignora y lo demás de su carta se guarda igual.
create or replace function private.orbit_guard_admin_fields()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- Sin sesión (panel de Supabase) o con la cuenta administradora: se permite todo.
  if (select auth.uid()) is null or private.orbit_is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.placement := null;
    new.created_at := now();
  else
    new.placement := old.placement;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
revoke all on function private.orbit_guard_admin_fields() from public, anon, authenticated;
drop trigger if exists orbit_cards_guard_admin_fields on public.orbit_cards;
create trigger orbit_cards_guard_admin_fields
before insert or update on public.orbit_cards
for each row execute function private.orbit_guard_admin_fields();

-- 2) Cuentas: ver quién tiene acceso y quitarlo (solo administración).
create or replace function public.orbit_admin_members()
returns table (email text, role text, status text, since timestamptz)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.orbit_is_admin() then
    raise exception 'Solo la cuenta administradora puede ver las cuentas.' using errcode = '42501';
  end if;
  return query
    select lower(u.email)::text,
           m.role,
           case when u.email_confirmed_at is null then 'sin confirmar' else 'activa' end,
           m.joined_at
    from public.orbit_members m
    join auth.users u on u.id = m.user_id
    union all
    select a.email, a.role, 'pendiente', a.created_at
    from private.orbit_allowed_emails a
    where not exists (
      select 1 from public.orbit_members m2
      join auth.users u2 on u2.id = m2.user_id
      where lower(u2.email) = a.email
    )
    order by 4;
end;
$$;
revoke all on function public.orbit_admin_members() from public, anon;
grant execute on function public.orbit_admin_members() to authenticated;

create or replace function public.orbit_revoke_partner(target_email text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(target_email));
begin
  if not private.orbit_is_admin() then
    raise exception 'Solo la cuenta administradora puede quitar un acceso.' using errcode = '42501';
  end if;
  -- Nunca quita a administración; sus cartas se quedan en el cielo.
  delete from private.orbit_allowed_emails a where a.email = normalized_email and a.role = 'partner';
  delete from public.orbit_members m
  using auth.users u
  where m.user_id = u.id and lower(u.email) = normalized_email and m.role = 'partner';
  return true;
end;
$$;
revoke all on function public.orbit_revoke_partner(text) from public, anon;
grant execute on function public.orbit_revoke_partner(text) to authenticated;

-- 3) Habilitar a Valeria (su cuenta ya fue creada) y dar su correo por confirmado,
--    para que pueda entrar sin esperar el correo de confirmación.
insert into private.orbit_allowed_emails (email, role)
values ('perezmartinezvaleria068@gmail.com', 'partner')
on conflict (email) do update set role = 'partner';

insert into public.orbit_members (user_id, role)
select u.id, 'partner' from auth.users u
where lower(u.email) = 'perezmartinezvaleria068@gmail.com'
on conflict (user_id) do nothing;

update auth.users
set email_confirmed_at = coalesce(email_confirmed_at, now())
where lower(email) = 'perezmartinezvaleria068@gmail.com';

-- 4) Que la app reciba al instante los cambios nuevos.
notify pgrst, 'reload schema';

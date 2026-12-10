-- Admin menus are presentation only. Protect the read RPCs themselves.
begin;

create or replace function public.get_admin_users_and_vehicles()
returns table (
  user_id uuid, email text, full_name text, role text,
  created_at timestamptz, vehicle_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Only admins can view user accounts.' using errcode = '42501';
  end if;

  return query
  select p.id, p.email, p.full_name, p.role, p.created_at,
    (select count(*) from public.vehicles v where v.user_id = p.id)
  from public.profiles p
  order by p.created_at desc;
end;
$$;

create or replace function public.admin_get_user_vehicles(target_user_id uuid)
returns table (
  id uuid, brand text, model text, year smallint,
  nickname text, fuel_efficiency_km_per_liter numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Only admins can view other users'' vehicles.' using errcode = '42501';
  end if;

  return query
  select v.id, v.brand, v.model, v.year, v.nickname, v.fuel_efficiency_km_per_liter
  from public.vehicles v
  where v.user_id = target_user_id
  order by v.created_at asc;
end;
$$;

revoke all on function public.get_admin_users_and_vehicles(),
  public.admin_get_user_vehicles(uuid) from public, anon;
grant execute on function public.get_admin_users_and_vehicles(),
  public.admin_get_user_vehicles(uuid) to authenticated;

commit;

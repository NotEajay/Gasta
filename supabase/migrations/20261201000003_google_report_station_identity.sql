-- Keep Google-selected report branches connected to future map visits by
-- their exact Place ID, without overwriting existing official station records.
begin;
drop index if exists public.fuel_stations_community_name_region_idx;
create unique index fuel_stations_community_name_region_idx on public.fuel_stations(name,region_id)
  where source_type='community' and google_place_id is null;

create or replace function public.create_fuel_station(
  p_name text,
  p_oil_company_id uuid,
  p_region_id uuid,
  p_latitude numeric,
  p_longitude numeric,
  p_address text default null,
  p_brand_label text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_station_id uuid;
  v_name text := trim(p_name);
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if v_name = '' then
    raise exception 'Station name is required';
  end if;

  select s.id into v_station_id
  from public.fuel_stations s
  where s.source_type = 'community'
    and s.google_place_id is null
    and s.region_id = p_region_id
    and lower(s.name) = lower(v_name)
  limit 1;

  if v_station_id is not null then
    update public.fuel_stations
    set
      oil_company_id = p_oil_company_id,
      brand_label = nullif(trim(p_brand_label), ''),
      updated_at = now()
    where id = v_station_id;
    return v_station_id;
  end if;

  insert into public.fuel_stations (
    name, oil_company_id, region_id, latitude, longitude, address, created_by, brand_label
  )
  values (
    v_name,
    p_oil_company_id,
    p_region_id,
    p_latitude,
    p_longitude,
    nullif(trim(p_address), ''),
    v_user_id,
    nullif(trim(p_brand_label), '')
  )
  returning id into v_station_id;

  return v_station_id;
end;
$$;

create or replace function public.get_or_create_google_fuel_station(
  p_google_place_id text, p_name text, p_oil_company_id uuid, p_region_id uuid,
  p_latitude numeric, p_longitude numeric, p_address text
) returns uuid language plpgsql security definer set search_path=public as $$
declare
  v_user uuid := auth.uid();
  v_place text := regexp_replace(trim(p_google_place_id), '^places/', '');
  v_id uuid;
  v_company uuid;
begin
  if v_user is null then raise exception 'Not authenticated'; end if;
  if v_place is null or length(v_place)<5 or length(v_place)>512 or v_place !~ '^[A-Za-z0-9_-]+$' then
    raise exception 'Invalid Google station identity';
  end if;
  if nullif(trim(p_name),'') is null or p_latitude is null or p_longitude is null
     or p_latitude not between 4 and 22.5 or p_longitude not between 116 and 127 then
    raise exception 'Select a valid Philippine station';
  end if;
  insert into public.fuel_stations(name,oil_company_id,region_id,latitude,longitude,address,google_place_id,created_by,source_type)
    values(trim(p_name),p_oil_company_id,p_region_id,p_latitude,p_longitude,nullif(trim(p_address),''),v_place,v_user,'community')
    on conflict(google_place_id) do nothing;
  select id,oil_company_id into v_id,v_company from public.fuel_stations where google_place_id=v_place;
  if v_id is null or v_company<>p_oil_company_id then raise exception 'Station company does not match. Choose the station again.'; end if;
  return v_id;
end;
$$;
revoke all on function public.get_or_create_google_fuel_station(text,text,uuid,uuid,numeric,numeric,text) from public,anon;
grant execute on function public.get_or_create_google_fuel_station(text,text,uuid,uuid,numeric,numeric,text) to authenticated,service_role;
create or replace view public.fresh_verified_community_prices as
select distinct on (r.station_id, r.fuel_type_id)
  r.id as report_id, r.station_id, r.fuel_type_id, r.reported_price,
  r.verified_at, s.name as station_name, s.oil_company_id, s.region_id,
  s.latitude, s.longitude, s.address,
  r.created_at as reported_at, public.community_report_expires_at(r) as expires_at, s.google_place_id
from public.community_fuel_reports r
join public.fuel_stations s on s.id = r.station_id
where r.status = 'verified'
  and r.verified_at >= now() - interval '7 days'
  and public.community_report_expires_at(r) > now()
order by r.station_id, r.fuel_type_id, r.verified_at desc;

-- Once a branch has a Place ID, client updates must not move verified prices
-- onto another branch. The authenticated creation RPC is the controlled path.
drop policy if exists fuel_stations_google_identity_insert_guard on public.fuel_stations;
create policy fuel_stations_google_identity_insert_guard on public.fuel_stations
  as restrictive for insert to authenticated with check (google_place_id is null);
drop policy if exists fuel_stations_google_identity_update_guard on public.fuel_stations;
create policy fuel_stations_google_identity_update_guard on public.fuel_stations
  as restrictive for update to authenticated using (google_place_id is null) with check (google_place_id is null);

notify pgrst,'reload schema';
commit;

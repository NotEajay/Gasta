-- Observations remain in history. Eligibility ends seven days after reporting,
-- or when a newer effective DOE week for the same region and fuel is loaded.
-- A re-import of the same/older bulletin does not invalidate a newer observation.
-- The unnamed composite argument exposes a PostgREST computed field, not an RPC.
begin;

create or replace function public.community_report_expires_at(public.community_fuel_reports)
returns timestamptz language sql stable set search_path = public as $$
  select least(
    $1.created_at + interval '7 days',
    coalesce((
      select min(greatest(b.created_at, b.bulletin_date::timestamp at time zone 'Asia/Manila'))
      from public.fuel_stations s
      join public.fuel_prices p on p.region_id = s.region_id and p.fuel_type_id = $1.fuel_type_id
      join public.fuel_price_bulletins b on b.id = p.bulletin_id
      where s.id = $1.station_id
        and b.bulletin_date > ($1.created_at at time zone 'Asia/Manila')::date
        and b.bulletin_date <= (now() at time zone 'Asia/Manila')::date
    ), 'infinity'::timestamptz)
  );
$$;
revoke all on function public.community_report_expires_at(public.community_fuel_reports) from public, anon;
grant execute on function public.community_report_expires_at(public.community_fuel_reports) to authenticated, service_role;

create or replace view public.fresh_verified_community_prices as
select distinct on (r.station_id, r.fuel_type_id)
  r.id as report_id, r.station_id, r.fuel_type_id, r.reported_price,
  r.verified_at, s.name as station_name, s.oil_company_id, s.region_id,
  s.latitude, s.longitude, s.address,
  r.created_at as reported_at, public.community_report_expires_at(r) as expires_at
from public.community_fuel_reports r
join public.fuel_stations s on s.id = r.station_id
where r.status = 'verified'
  and r.verified_at >= now() - interval '7 days'
  and public.community_report_expires_at(r) > now()
order by r.station_id, r.fuel_type_id, r.verified_at desc;

create or replace function public.confirm_community_fuel_report(
  p_report_id uuid,
  p_observed_price numeric default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_report public.community_fuel_reports%rowtype;
  v_observed numeric;
  v_match_tolerance constant numeric := 0.50;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_report
  from public.community_fuel_reports
  where id = p_report_id
  for update;

  if not found then
    raise exception 'Report not found';
  end if;

  if v_report.status <> 'pending' then
    raise exception 'Only pending reports can be confirmed';
  end if;

  if public.community_report_expires_at(v_report) <= now() then
    raise exception 'This report has expired. Submit a new observation instead.';
  end if;

  if v_report.reported_by = v_user_id then
    raise exception 'Authors cannot confirm their own report';
  end if;

  v_observed := coalesce(p_observed_price, v_report.reported_price);

  if abs(v_observed - v_report.reported_price) > v_match_tolerance then
    raise exception 'Observed price must be within ±0.50/L of the reported price';
  end if;

  insert into public.community_fuel_report_confirmations (
    report_id, user_id, observed_price
  )
  values (p_report_id, v_user_id, v_observed);
end;
$$;

create or replace function public.submit_community_fuel_report(
  p_station_id uuid,
  p_fuel_type_id uuid,
  p_reported_price numeric,
  p_notes text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_report_id uuid;
  v_has_conflict boolean := false;
  v_conflict_tolerance constant numeric := 1.00;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_reported_price <= 0 then
    raise exception 'Price must be greater than zero';
  end if;

  select exists (
    select 1
    from public.community_fuel_reports r
    where r.station_id = p_station_id
      and r.fuel_type_id = p_fuel_type_id
      and r.status in ('pending', 'needs_review')
      and public.community_report_expires_at(r) > now()
      and abs(r.reported_price - p_reported_price) > v_conflict_tolerance
  ) into v_has_conflict;

  insert into public.community_fuel_reports (
    station_id, fuel_type_id, reported_price, reported_by, status, notes
  )
  values (
    p_station_id,
    p_fuel_type_id,
    p_reported_price,
    v_user_id,
    case when v_has_conflict then 'needs_review' else 'pending' end,
    nullif(trim(p_notes), '')
  )
  returning id into v_report_id;

  if v_has_conflict then
    update public.community_fuel_reports
    set status = 'needs_review'
    where station_id = p_station_id
      and fuel_type_id = p_fuel_type_id
      and status in ('pending', 'needs_review')
      and public.community_report_expires_at(community_fuel_reports) > now()
      and id <> v_report_id
      and abs(reported_price - p_reported_price) > v_conflict_tolerance;
  end if;

  return v_report_id;
end;
$$;

notify pgrst, 'reload schema';
commit;

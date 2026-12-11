begin;

-- Existing owner-only access to rejected and expired review reports stays in place.
drop policy if exists community_active_review_read on public.community_fuel_reports;
create policy community_active_review_read on public.community_fuel_reports
  for select to authenticated using (
    status = 'needs_review' and public.community_report_expires_at(community_fuel_reports) > now()
  );

create or replace function public.sync_community_report_confirmation_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_report community_fuel_reports%rowtype;
  v_required_confirmations constant integer := 3;
begin
  select count(*)::integer into v_count
  from public.community_fuel_report_confirmations
  where report_id = coalesce(new.report_id, old.report_id);

  update public.community_fuel_reports
  set confirmation_count = v_count
  where id = coalesce(new.report_id, old.report_id)
  returning * into v_report;

  if v_report.status in ('pending', 'needs_review')
     and v_count >= v_required_confirmations then
    update public.community_fuel_reports
    set
      status = 'verified',
      verified_at = now(),
      verified_by = null
    where id = v_report.id
      and status in ('pending', 'needs_review');
  end if;

  return coalesce(new, old);
end;
$$;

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

  -- Serialize competing votes before locking individual reports.
  perform pg_advisory_xact_lock(hashtextextended(r.station_id::text || ':' || r.fuel_type_id::text, 0))
    from public.community_fuel_reports r where r.id = p_report_id;

  select * into v_report
  from public.community_fuel_reports
  where id = p_report_id
  for update;

  if not found then
    raise exception 'Report not found';
  end if;

  if v_report.status not in ('pending', 'needs_review') then
    raise exception 'Only pending or under-review reports can be confirmed';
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
  -- The AFTER INSERT trigger has already counted this vote.
  if v_report.status = 'needs_review' and exists (
    select 1 from public.community_fuel_reports where id = p_report_id and status = 'verified'
  ) then
    update public.community_fuel_reports r
       set status = 'rejected', rejected_at = now(),
           rejection_reason = 'A conflicting price received three independent confirmations.'
     where r.station_id = v_report.station_id and r.fuel_type_id = v_report.fuel_type_id
       and r.id <> p_report_id and r.status = 'needs_review'
       and abs(r.reported_price - v_report.reported_price) > 1.00
       and public.community_report_expires_at(r) > now();
  end if;
end;
$$;

commit;

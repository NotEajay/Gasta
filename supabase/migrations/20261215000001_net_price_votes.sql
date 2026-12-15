begin;

-- Reassess the station/fuel together after a complete vote or an observation.
create or replace function public.refresh_price_consensus(st uuid, ft uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(st::text || ':' || ft::text,0));
 with active as materialized (
  select r.*, confirmation_count-dispute_count as score
  from public.community_fuel_reports r
  where station_id=st and fuel_type_id=ft and status in ('pending','verified','needs_review')
   and public.community_report_expires_at(r)>now()
 ), decisions as (
  select a.id, case
   when a.score<=-3 then 'rejected'
   when a.score>=3 then 'verified'
   when a.dispute_count>0 or exists (
      select 1 from active b where b.id<>a.id and b.score > -3
       and abs(b.reported_price-a.reported_price)>1.00
   ) then 'needs_review'
   else 'pending' end as outcome
  from active a
 )
 update public.community_fuel_reports r set status=d.outcome,
  verified_at=case when d.outcome='verified' then coalesce(r.verified_at,now()) end,
  rejected_at=case when d.outcome='rejected' then now() end,
  rejection_reason=case when d.outcome='rejected' then 'Downvotes exceeded upvotes by at least three.' end
 from decisions d where r.id=d.id and r.status<>d.outcome;
end;
$$;
revoke all on function public.refresh_price_consensus(uuid,uuid) from public,anon,authenticated;

create or replace function public.refresh_after_observation()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 perform public.refresh_price_consensus(coalesce(new.station_id,old.station_id),coalesce(new.fuel_type_id,old.fuel_type_id));
 return null;
end;
$$;
drop trigger if exists refresh_observations on public.community_fuel_reports;
create trigger refresh_observations after insert or delete on public.community_fuel_reports
 for each row execute function public.refresh_after_observation();

create or replace function public.sync_community_report_confirmation_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_report community_fuel_reports%rowtype;

begin
  select count(*)::integer into v_count
  from public.community_fuel_report_confirmations
  where report_id = coalesce(new.report_id, old.report_id);

  update public.community_fuel_reports
  set confirmation_count = v_count
  where id = coalesce(new.report_id, old.report_id)
  returning * into v_report;

  if found then
    perform public.refresh_price_consensus(v_report.station_id,v_report.fuel_type_id);
  end if;
  return coalesce(new,old);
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

  if exists (select 1 from public.community_price_disputes
             where report_id=p_report_id and user_id=v_user_id) then
    raise exception 'You already disputed this price';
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
create or replace function public.dispute_community_price(p_report_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  voter uuid := auth.uid();
  target public.community_fuel_reports%rowtype;
  negatives integer;
begin
  if voter is null then raise exception 'Not authenticated'; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.station_id::text || ':' || r.fuel_type_id::text, 0))
    from public.community_fuel_reports r where r.id = p_report_id;
  select * into target from public.community_fuel_reports where id=p_report_id for update;
  if not found or target.status not in ('pending','needs_review','verified') then
    raise exception 'Report unavailable';
  end if;
  if voter=target.reported_by then raise exception 'Authors cannot dispute their own report'; end if;
  if public.community_report_expires_at(target)<=now() then raise exception 'Report expired'; end if;
  insert into public.community_price_disputes(report_id,user_id) values(p_report_id,voter);
  -- Replace an earlier positive vote in this same transaction.
  delete from public.community_fuel_report_confirmations where report_id=p_report_id and user_id=voter;
  select count(*) into negatives from public.community_price_disputes where report_id=p_report_id;
  update public.community_fuel_reports
  set dispute_count=negatives where id=p_report_id;
  perform public.refresh_price_consensus(target.station_id,target.fuel_type_id);
end;
$$;
create or replace function public.set_price_vote(p_report_id uuid,p_vote integer)
returns void language plpgsql security definer set search_path=public as $$
declare
 voter uuid := auth.uid();
 target public.community_fuel_reports%rowtype;
 old_vote integer;

begin
 if voter is null then raise exception 'Not authenticated'; end if;
 if p_vote is null or p_vote not in (-1,0,1) then raise exception 'Invalid vote'; end if;
 perform pg_advisory_xact_lock(hashtextextended(r.station_id::text || ':' || r.fuel_type_id::text,0))
  from public.community_fuel_reports r where r.id=p_report_id;
 select * into target from public.community_fuel_reports where id=p_report_id for update;
 if not found or target.status not in ('pending','needs_review','verified') then raise exception 'Report unavailable'; end if;
 if voter=target.reported_by then raise exception 'Authors cannot vote'; end if;
 if public.community_report_expires_at(target)<=now() then raise exception 'Report expired'; end if;
 old_vote := public.my_price_vote(target);
 if p_vote=old_vote then return; end if;
 if p_vote=-1 then
   perform public.dispute_community_price(p_report_id);
   return;
 end if;
 if old_vote=-1 then
   delete from public.community_price_disputes where report_id=p_report_id and user_id=voter;
   update public.community_fuel_reports set dispute_count=dispute_count-1 where id=p_report_id;
 elsif old_vote=1 then
   delete from public.community_fuel_report_confirmations where report_id=p_report_id and user_id=voter;
 end if;
 if p_vote=1 then
   if target.status='verified' then
     insert into public.community_fuel_report_confirmations(report_id,user_id,observed_price)
      values(p_report_id,voter,target.reported_price);
   else
     perform public.confirm_community_fuel_report(p_report_id,null);
   end if;
 end if;
 perform public.refresh_price_consensus(target.station_id,target.fuel_type_id);
end;
$$;
-- Reopen only still-current reports closed by the former automatic vote rules.
update public.community_fuel_reports r set status='needs_review', rejected_at=null,rejection_reason=null
 where status='rejected' and public.community_report_expires_at(r)>now()
 and rejection_reason in ('Three independent drivers disputed this price.',
 'A conflicting price reached a score of three.',
 'A conflicting price received three independent confirmations.');
do $$
declare pair record;
begin
 for pair in select distinct station_id,fuel_type_id from public.community_fuel_reports r
  where r.created_at>now()-interval '7 days' and status in ('pending','verified','needs_review')
 loop perform public.refresh_price_consensus(pair.station_id,pair.fuel_type_id); end loop;
end;
$$;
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
  and r.confirmation_count-r.dispute_count>=3
order by r.station_id, r.fuel_type_id, r.verified_at desc;
notify pgrst,'reload schema';
commit;

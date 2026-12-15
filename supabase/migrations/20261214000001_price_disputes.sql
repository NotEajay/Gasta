begin;

alter table public.community_fuel_reports
  add column if not exists dispute_count integer not null default 0 check (dispute_count >= 0);

create table if not exists public.community_price_disputes (
  report_id uuid references public.community_fuel_reports(id) on delete cascade,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (report_id,user_id)
);
alter table public.community_price_disputes enable row level security;
revoke all on public.community_price_disputes from anon, authenticated, public;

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
     and v_count - v_report.dispute_count >= v_required_confirmations then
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
  set dispute_count=negatives,
      status=case when negatives>=3 then 'rejected'
                  when confirmation_count-negatives>=3 then 'verified' else 'needs_review' end,
      verified_at=case when negatives<3 and confirmation_count-negatives>=3 then verified_at end,
      rejected_at=case when negatives>=3 then now() end,
      rejection_reason=case when negatives>=3 then 'Three independent drivers disputed this price.' end
  where id=p_report_id;
end;
$$;
revoke all on function public.dispute_community_price(uuid) from public,anon;
grant execute on function public.dispute_community_price(uuid) to authenticated;

-- PostgREST computed column. Only the caller's own choice is returned.
create or replace function public.my_price_vote(public.community_fuel_reports)
returns integer language sql stable security definer set search_path=public as $$
 select case
 when exists(select 1 from public.community_price_disputes where report_id=$1.id and user_id=auth.uid()) then -1
 when exists(select 1 from public.community_fuel_report_confirmations where report_id=$1.id and user_id=auth.uid()) then 1
 else 0 end;
$$;
revoke all on function public.my_price_vote(public.community_fuel_reports) from public,anon;
grant execute on function public.my_price_vote(public.community_fuel_reports) to authenticated;

create or replace function public.set_price_vote(p_report_id uuid,p_vote integer)
returns void language plpgsql security definer set search_path=public as $$
declare
 voter uuid := auth.uid();
 target public.community_fuel_reports%rowtype;
 old_vote integer;
 score integer;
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
 select confirmation_count-dispute_count into score from public.community_fuel_reports where id=p_report_id;
 if score>=3 then
   update public.community_fuel_reports set status='verified',verified_at=coalesce(verified_at,now()) where id=p_report_id;
   if target.status='needs_review' then
     update public.community_fuel_reports r set status='rejected',rejected_at=now(),
       rejection_reason='A conflicting price reached a score of three.'
     where r.station_id=target.station_id and r.fuel_type_id=target.fuel_type_id and r.id<>p_report_id
       and r.status='needs_review' and abs(r.reported_price-target.reported_price)>1
       and public.community_report_expires_at(r)>now();
   end if;
 elsif target.status='verified' then
   update public.community_fuel_reports set status='needs_review', verified_at=null where id=p_report_id;
 end if;
end;
$$;
revoke all on function public.set_price_vote(uuid,integer) from public,anon;
grant execute on function public.set_price_vote(uuid,integer) to authenticated;
notify pgrst, 'reload schema';
commit;

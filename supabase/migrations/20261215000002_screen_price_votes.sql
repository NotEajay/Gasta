begin;

alter table public.community_fuel_reports add column if not exists held_upvotes integer not null default 0;
create table if not exists public.community_vote_holds (
 report_id uuid references public.community_fuel_reports(id) on delete cascade,
 user_id uuid references auth.users(id) on delete cascade,
 reason text not null, flagged_at timestamptz not null default now(),
 primary key(report_id,user_id)
);
alter table public.community_vote_holds enable row level security;
revoke all on public.community_vote_holds from public, anon, authenticated;
create index if not exists community_author_recent on public.community_fuel_reports(reported_by,created_at desc,id desc);
create index if not exists community_voter_recent on public.community_fuel_report_confirmations(user_id,created_at desc);

-- Only actual upvotes are assessed. A hold stays associated with this report
-- so toggling the same vote cannot reset its eligibility.
create or replace function public.screen_price_upvotes(rid uuid)
returns void language plpgsql security definer set search_path=public as $$
declare
 r public.community_fuel_reports%rowtype;
begin
 select * into r from public.community_fuel_reports where id=rid for update;
 if not found then return; end if;
 with voters as materialized (
  select user_id,created_at from public.community_fuel_report_confirmations where report_id=rid
 ), bursts as (
  select v.created_at as start_at from voters v join voters w
    on w.created_at between v.created_at and v.created_at+interval '60 seconds'
  group by v.user_id,v.created_at having count(*)>=5
 ), recent as (
  select id from public.community_fuel_reports
  where reported_by=r.reported_by and created_at>=now()-interval '30 days'
   and (created_at,id)<=(r.created_at,r.id)
  order by created_at desc,id desc limit 5
 ), regulars as (
  select c.user_id from recent h join public.community_fuel_report_confirmations c on c.report_id=h.id
  group by c.user_id having count(*)=5
 ), flags as (
  select v.user_id,case
   when exists(select 1 from bursts b where v.created_at between b.start_at and b.start_at+interval '60 seconds') then 'rapid'
   when (select count(*) from regulars)>=3 and v.user_id in (select user_id from regulars) then 'repeated_group'
   when (select count(*) from public.community_fuel_report_confirmations c join public.community_fuel_reports a on a.id=c.report_id
          where c.user_id=v.user_id and a.reported_by=r.reported_by and c.created_at>=now()-interval '30 days')>=3
    and (select count(*) from public.community_fuel_report_confirmations c join public.community_fuel_reports a on a.id=c.report_id
          where c.user_id=r.reported_by and a.reported_by=v.user_id and c.created_at>=now()-interval '30 days')>=3
    then 'reciprocal' end as reason from voters v
 )
 insert into public.community_vote_holds(report_id,user_id,reason)
 select rid,user_id,reason from flags where reason is not null
 on conflict do nothing;

 update public.community_fuel_reports set (confirmation_count,held_upvotes)=(
  select count(*) filter(where h.user_id is null),count(h.user_id)
  from public.community_fuel_report_confirmations c
  left join public.community_vote_holds h using(report_id,user_id)
  where c.report_id=rid
 ) where id=rid;
 perform public.refresh_price_consensus(r.station_id,r.fuel_type_id);
end;
$$;
revoke all on function public.screen_price_upvotes(uuid) from public,anon,authenticated;

create or replace function public.sync_community_report_confirmation_count()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 perform public.screen_price_upvotes(coalesce(new.report_id,old.report_id));
 return coalesce(new,old);
end;
$$;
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
   when a.held_upvotes>0 or a.dispute_count>0 or exists (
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


do $$
declare rid uuid;
begin
 for rid in select id from public.community_fuel_reports r
  where r.status in ('verified','needs_review','pending') and r.created_at>now()-interval '7 days'
   and public.community_report_expires_at(r)>now()
 loop perform public.screen_price_upvotes(rid); end loop;
end;
$$;
notify pgrst,'reload schema';
commit;

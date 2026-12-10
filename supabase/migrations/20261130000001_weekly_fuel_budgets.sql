-- Weekly budgets are independent of fuel_budgets: monthly rows, uniqueness,
-- readers, and historical insights keep their existing contract.
-- Weeks start Monday; [start, next Monday) uses the existing UTC refill dates.
begin;

create table public.weekly_fuel_budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1
    and week_start between date '2020-01-01' and date '2100-12-31'),
  limit_amount numeric(12, 2) not null check (limit_amount > 0 and limit_amount <> 'NaN'::numeric),
  alert_threshold_percent smallint not null default 80 check (alert_threshold_percent between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, week_start)
);
alter table public.weekly_fuel_budgets enable row level security;
create policy weekly_fuel_budgets_own on public.weekly_fuel_budgets
  for all to authenticated
  using (user_id = (select auth.uid()) and (select public.has_live_account()))
  with check (user_id = (select auth.uid()) and (select public.has_live_account()));
revoke all on public.weekly_fuel_budgets from public, anon;
grant select, insert, update, delete on public.weekly_fuel_budgets to authenticated;
create trigger weekly_fuel_budgets_set_updated_at before update on public.weekly_fuel_budgets
  for each row execute function public.set_updated_at();

-- Like monthly_budget_analytics, aggregate accepted shares even for revoked
-- collaborators. The caller is always auth.uid(); pending/voided shares do not
-- count. Deleted accounts cannot read retained participant history.
create function public.weekly_budget_analytics(p_week_start date)
returns table (
  row_kind text,
  vehicle_id uuid,
  brand text,
  model text,
  year smallint,
  nickname text,
  actual_spend numeric,
  known_attributed_liters numeric,
  relevant_refill_count bigint,
  refills_with_liters_count bigint,
  logged_trip_count bigint,
  logged_distance_km numeric,
  estimated_trip_cost numeric
)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if p_week_start is null or extract(isodow from p_week_start) <> 1
    or p_week_start < date '2020-01-01' or p_week_start > date '2100-12-31' then
    raise exception 'Choose a valid Monday for the weekly budget.';
  end if;
  if not public.has_live_account() then return; end if;
  return query
  with refill_side as (
    select
      r.vehicle_id,
      sum(a.amount) as actual_spend,
      sum(
        case
          when r.liters is not null and r.total_amount > 0
          then r.liters * (a.amount / r.total_amount)
        end
      ) as known_attributed_liters,
      count(distinct r.id) as relevant_refill_count,
      count(distinct r.id) filter (where r.liters is not null) as refills_with_liters_count
    from public.refill_allocations a
    join public.vehicle_refills r on r.id = a.refill_id
    where a.user_id = auth.uid()
      and a.status = 'accepted'
      and r.voided_at is null
      and r.occurred_at >= (p_week_start::timestamp at time zone 'UTC')
      and r.occurred_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    group by r.vehicle_id
  ),
  trip_side as (
    select
      t.vehicle_id,
      count(*) as logged_trip_count,
      sum(t.distance_km) as logged_distance_km,
      sum(
        coalesce((
          select sum(
            case
              when (e->'raw'->>'fuelCost') ~ '^-?[0-9]+(\.[0-9]+)?$'
              then (e->'raw'->>'fuelCost')::numeric
              else 0
            end
          )
          from jsonb_array_elements(t.mode_evaluations) e
          where e->>'modeCode' = 'OWN_VEHICLE'
        ), 0)
      ) as estimated_trip_cost
    from public.trip_records t
    where t.user_id = auth.uid()
      and t.vehicle_id is not null
      and t.created_at >= (p_week_start::timestamp at time zone 'UTC')
      and t.created_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    group by t.vehicle_id
  ),
  per_vehicle as (
    select
      coalesce(rs.vehicle_id, ts.vehicle_id) as vehicle_id,
      coalesce(rs.actual_spend, 0) as actual_spend,
      rs.known_attributed_liters,
      coalesce(rs.relevant_refill_count, 0) as relevant_refill_count,
      coalesce(rs.refills_with_liters_count, 0) as refills_with_liters_count,
      coalesce(ts.logged_trip_count, 0) as logged_trip_count,
      coalesce(ts.logged_distance_km, 0) as logged_distance_km,
      coalesce(ts.estimated_trip_cost, 0) as estimated_trip_cost
    from refill_side rs
    full outer join trip_side ts on ts.vehicle_id = rs.vehicle_id
  )
  (
  select
    'vehicle'::text as row_kind,
    pv.vehicle_id,
    v.brand,
    v.model,
    v.year,
    v.nickname,
    pv.actual_spend,
    pv.known_attributed_liters,
    pv.relevant_refill_count,
    pv.refills_with_liters_count,
    pv.logged_trip_count,
    pv.logged_distance_km,
    pv.estimated_trip_cost
  from per_vehicle pv
  join public.vehicles v on v.id = pv.vehicle_id
  order by pv.actual_spend desc, pv.logged_distance_km desc, v.brand
  )


  union all
  select
    'total'::text as row_kind,
    null::uuid as vehicle_id,
    null::text as brand,
    null::text as model,
    null::smallint as year,
    null::text as nickname,
    coalesce((select sum(actual_spend) from per_vehicle), 0) as actual_spend,
    coalesce((select sum(known_attributed_liters) from per_vehicle), 0) as known_attributed_liters,
    coalesce((select sum(relevant_refill_count) from per_vehicle), 0)::bigint as relevant_refill_count,
    coalesce((select sum(refills_with_liters_count) from per_vehicle), 0)::bigint as refills_with_liters_count,
    (
      select count(*) from public.trip_records t
      where t.user_id = auth.uid()
        and t.created_at >= (p_week_start::timestamp at time zone 'UTC')
        and t.created_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    ) as logged_trip_count,
    (
      select coalesce(sum(t.distance_km), 0) from public.trip_records t
      where t.user_id = auth.uid()
        and t.created_at >= (p_week_start::timestamp at time zone 'UTC')
        and t.created_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    ) as logged_distance_km,
    (
      select coalesce(sum(
        coalesce((
          select sum(
            case
              when (e->'raw'->>'fuelCost') ~ '^-?[0-9]+(\.[0-9]+)?$'
              then (e->'raw'->>'fuelCost')::numeric
              else 0
            end
          )
          from jsonb_array_elements(t.mode_evaluations) e
          where e->>'modeCode' = 'OWN_VEHICLE'
        ), 0)
      ), 0)
      from public.trip_records t
      where t.user_id = auth.uid()
        and t.created_at >= (p_week_start::timestamp at time zone 'UTC')
        and t.created_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    ) as estimated_trip_cost
  order by 1 desc, 7 desc;
end;
$$;
revoke all on function public.weekly_budget_analytics(date) from public, anon;
grant execute on function public.weekly_budget_analytics(date) to authenticated;
commit;

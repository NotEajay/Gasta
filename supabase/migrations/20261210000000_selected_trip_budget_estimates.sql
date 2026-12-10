-- One explicitly saved private-vehicle recommendation, never the sum of alternatives.
-- Legacy payloads with exactly one untagged private vehicle remain readable.
-- Ambiguous/malformed historical comparisons contribute no invented cost.
begin;
create or replace function gasta_private.selected_trip_fuel_cost(
  p_evaluations jsonb, p_vehicle_id uuid, p_recommended_mode text
) returns numeric language sql immutable set search_path = '' as $$
  with own as (
    select e from jsonb_array_elements(
      case when jsonb_typeof(p_evaluations) = 'array' then p_evaluations else '[]'::jsonb end
    ) e where e->>'modeCode' = 'OWN_VEHICLE'
  ), matched as (
    select e from own where
      nullif(e->>'vehicleId', '') = p_vehicle_id::text
      or (nullif(e->>'vehicleId', '') is null and
        (p_vehicle_id is null or (select count(*) from own) = 1))
  ), chosen as (
    select e from matched where (select count(*) from matched) = 1
  )
  select case when p_recommended_mode = 'OWN_VEHICLE' then (
    select case when e->'raw'->>'fuelCost' ~ '^[0-9]+(\.[0-9]+)?$' then
      case when (e->'raw'->>'fuelCost')::numeric <= 9007199254740991
        then (e->'raw'->>'fuelCost')::numeric end end from chosen
  ) end;
$$;
revoke all on function gasta_private.selected_trip_fuel_cost(jsonb, uuid, text) from public, anon, authenticated;

create or replace function gasta_private.monthly_budget_analytics(
  p_year int,
  p_month int
)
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
language sql
stable
security definer
set search_path = public
as $$
  with refill_side as (
    -- Actual responsibility, grouped the same way the headline figure is.
    select
      r.vehicle_id,
      sum(a.amount) as actual_spend,
      -- Proportional litres on the SAME accepted-amount basis as the pesos, so
      -- the two never disagree about how much of a refill is mine. NULL when
      -- liters is unknown, reported as partial coverage rather than as 0.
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
      and extract(year  from r.occurred_at at time zone 'UTC') = p_year
      and extract(month from r.occurred_at at time zone 'UTC') = p_month
    group by r.vehicle_id
  ),
  trip_side as (
    -- Logged trips ONLY, and ONLY the caller's own.
    --
    -- user_id = auth.uid() is explicit and load-bearing, not redundant with
    -- RLS: SECURITY DEFINER runs with the owner's rights, so RLS does NOT
    -- filter these rows for us. Without this predicate the
    -- trip_records_select_shared_vehicle policy would let one collaborator's
    -- trips on a shared vehicle land in another member's Budget.
    --
    -- vehicle_id IS NOT NULL: a trip with no vehicle cannot be attributed to a
    -- vehicle row, so it is excluded here. It still counts toward the month
    -- total below, which keeps the page's headline travel figures truthful.
    select
      t.vehicle_id,
      count(*) as logged_trip_count,
      sum(t.distance_km) as logged_distance_km,
      -- Matches estimateMonthlyFuelSpend(): the saved recommended vehicle only, read
      -- from the persisted evaluation payload. trip_records stores neither
      -- efficiency nor fuel price, so estimated LITRES are deliberately NOT
      -- derivable from a trip and are not returned.
      sum(
        coalesce(gasta_private.selected_trip_fuel_cost(t.mode_evaluations, t.vehicle_id, t.recommended_mode_code), 0)
      ) as estimated_trip_cost
    from public.trip_records t
    where t.user_id = auth.uid()
      and t.vehicle_id is not null
      and extract(year  from t.created_at at time zone 'UTC') = p_year
      and extract(month from t.created_at at time zone 'UTC') = p_month
    group by t.vehicle_id
  ),
  per_vehicle as (
    -- Full outer join: a vehicle can have accepted spend and no logged trips,
    -- or logged trips and no accepted spend. Both are worth showing and neither
    -- should erase the other.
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
  -- Wrapped in parentheses so this branch's ORDER BY is scoped to it. A bare
  -- `... order by ... union all ...` is a syntax error in Postgres: a set
  -- operation takes only ONE trailing ORDER BY, applied to the whole result.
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

  -- Totals, returned as a sentinel row so the client never re-aggregates and
  -- cannot disagree with the headline figure it is already showing.
  --
  -- Travel totals are MONTH-WIDE across all of the caller's trips, including the
  -- few with a NULL vehicle_id that the per-vehicle rows necessarily omit. That
  -- gap is why the page labels its travel numbers "logged trips" instead of
  -- claiming they equal the sum of the vehicle rows.
  select
    'total'::text as row_kind,
    null::uuid as vehicle_id,
    null::text as brand,
    null::text as model,
    null::smallint as year,
    null::text as nickname,
    coalesce((select sum(actual_spend) from per_vehicle), 0) as actual_spend,
    coalesce((select sum(known_attributed_liters) from per_vehicle), 0) as known_attributed_liters,
    coalesce((select sum(relevant_refill_count) from per_vehicle), 0) as relevant_refill_count,
    coalesce((select sum(refills_with_liters_count) from per_vehicle), 0) as refills_with_liters_count,
    (
      select count(*) from public.trip_records t
      where t.user_id = auth.uid()
        and extract(year  from t.created_at at time zone 'UTC') = p_year
        and extract(month from t.created_at at time zone 'UTC') = p_month
    ) as logged_trip_count,
    (
      select coalesce(sum(t.distance_km), 0) from public.trip_records t
      where t.user_id = auth.uid()
        and extract(year  from t.created_at at time zone 'UTC') = p_year
        and extract(month from t.created_at at time zone 'UTC') = p_month
    ) as logged_distance_km,
    (
      select coalesce(sum(
        coalesce(gasta_private.selected_trip_fuel_cost(t.mode_evaluations, t.vehicle_id, t.recommended_mode_code), 0)
      ), 0)
      from public.trip_records t
      where t.user_id = auth.uid()
        and extract(year  from t.created_at at time zone 'UTC') = p_year
        and extract(month from t.created_at at time zone 'UTC') = p_month
    ) as estimated_trip_cost
  -- Single trailing ORDER BY for the whole set operation.
  --
  -- Positional (ordinal) references, because Postgres only permits a UNION's
  -- ORDER BY to name output columns or positions -- not arbitrary expressions
  -- such as a CASE. Ordinals are used deliberately and are safe here because
  -- the RETURN TABLE column order above is fixed by this function's signature.
  --   1 = row_kind, 7 = actual_spend
  -- `row_kind` sorts 'total' after 'vehicle', so the sentinel row is always last.
  order by 1 desc, 7 desc
$$;

create or replace function public.weekly_budget_analytics(p_week_start date)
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
        coalesce(gasta_private.selected_trip_fuel_cost(t.mode_evaluations, t.vehicle_id, t.recommended_mode_code), 0)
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
        coalesce(gasta_private.selected_trip_fuel_cost(t.mode_evaluations, t.vehicle_id, t.recommended_mode_code), 0)
      ), 0)
      from public.trip_records t
      where t.user_id = auth.uid()
        and t.created_at >= (p_week_start::timestamp at time zone 'UTC')
        and t.created_at < ((p_week_start + 7)::timestamp at time zone 'UTC')
    ) as estimated_trip_cost
  order by 1 desc, 7 desc;
end;
$$;

commit;

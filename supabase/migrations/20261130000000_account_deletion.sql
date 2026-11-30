begin;

-- These keys identify participants in shared expenses, not accounts that can sign in.
create schema if not exists gasta_private;
revoke all on schema gasta_private from public, anon, authenticated;
create table gasta_private.refill_participants (id uuid primary key);
revoke all on gasta_private.refill_participants from public, anon, authenticated;

create function gasta_private.register_refill_participant()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into gasta_private.refill_participants (id) values (new.id);
  return new;
end;
$$;
revoke all on function gasta_private.register_refill_participant() from public, anon, authenticated;
create trigger gasta_register_refill_participant after insert on auth.users
  for each row execute function gasta_private.register_refill_participant();
insert into gasta_private.refill_participants (id) select id from auth.users;

-- Resolve the actual FK names: projects may have recreated them with SET NULL.
-- Fail atomically on an unexpected schema rather than leaving a second auth FK behind.
do $$
declare
  col record;
  fk name;
begin
  for col in select * from (values
    ('vehicle_refills', 'logged_by'), ('vehicle_refills', 'paid_by'),
    ('vehicle_refills', 'voided_by'), ('refill_allocations', 'user_id'),
    ('refill_allocations', 'created_by'), ('vehicle_shares', 'shared_by')
  ) as cols(tbl, attr) loop
    select c.conname into strict fk
    from pg_constraint c join pg_attribute a
      on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
    where c.contype = 'f' and c.conrelid = format('public.%I', col.tbl)::regclass
      and a.attname = col.attr and c.confrelid = 'auth.users'::regclass;
    execute format('alter table public.%I drop constraint %I, add constraint %I foreign key (%I) references gasta_private.refill_participants(id)',
      col.tbl, fk, fk, col.attr);
  end loop;
end;
$$;

alter table public.vehicles alter column user_id drop not null,
  add constraint vehicles_owner_or_archive check (user_id is not null or archived_at is not null);

create function gasta_private.prepare_account_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize history retention with inserts referencing these vehicles.
  perform 1 from public.vehicles where user_id = old.id order by id for update;
  -- Split writers lock the refill and then its shares before checking eligibility.
  perform 1 from public.vehicle_refills r join public.vehicles v on v.id = r.vehicle_id
    where v.user_id = old.id order by r.id for update of r;
  perform 1 from public.vehicle_shares s join public.vehicles v on v.id = s."vehicleID"
    where v.user_id = old.id or s.shared_with = old.id order by s."ShareID" for update of s;

  update public.refill_allocations a set status = 'cancelled', updated_at = now()
  where a.status = 'pending' and (a.user_id = old.id or exists (
    select 1 from public.vehicle_refills r join public.vehicles v on v.id = r.vehicle_id
    where r.id = a.refill_id and v.user_id = old.id
  ));
  delete from public.vehicle_shares where shared_with = old.id;
  update public.vehicle_shares s set role = 'Viewer'
  from public.vehicles v where v.id = s."vehicleID" and v.user_id = old.id
    and not s.revoked and s.role <> 'Viewer';

  -- Only detach vehicles needed for history. The usual Auth cascade removes the rest.
  update public.vehicles v set user_id = null, archived_at = coalesce(v.archived_at, now())
  where v.user_id = old.id and (
    exists (select 1 from public.vehicle_refills r where r.vehicle_id = v.id)
    or exists (select 1 from public.vehicle_shares s where s."vehicleID" = v.id)
    or exists (select 1 from public.trip_records t where t.vehicle_id = v.id and t.user_id <> old.id)
    or exists (select 1 from public.saved_trips t where t.vehicle_id = v.id and t.user_id <> old.id)
  );
  delete from gasta_private.refill_participants p where p.id = old.id
    and not exists (select 1 from public.vehicle_refills r where p.id in (r.logged_by, r.paid_by, r.voided_by))
    and not exists (select 1 from public.refill_allocations a where p.id in (a.created_by, a.user_id))
    and not exists (select 1 from public.vehicle_shares s where s.shared_by = p.id);
  return old;
end;
$$;
revoke all on function gasta_private.prepare_account_deletion() from public, anon, authenticated;
create trigger gasta_prepare_account_deletion before delete on auth.users
  for each row execute function gasta_private.prepare_account_deletion();

-- An ownerless archive must never match a caller, including in SECURITY DEFINER RPCs.
create or replace function public.archive_vehicle(p_vehicle_id uuid)
returns public.vehicles language plpgsql security definer set search_path = '' as $$
declare v public.vehicles;
begin
  select * into v from public.vehicles where id = p_vehicle_id for update;
  if not found then raise exception 'Vehicle not found.'; end if;
  if auth.uid() is null or v.user_id is distinct from auth.uid() then
    raise exception 'Only the vehicle owner can archive this vehicle.';
  end if;
  if v.archived_at is null then
    update public.vehicles set archived_at = now() where id = p_vehicle_id returning * into v;
  end if;
  return v;
end;
$$;
create or replace function public.restore_vehicle(p_vehicle_id uuid)
returns public.vehicles language plpgsql security definer set search_path = '' as $$
declare v public.vehicles;
begin
  select * into v from public.vehicles where id = p_vehicle_id for update;
  if not found then raise exception 'Vehicle not found.'; end if;
  if auth.uid() is null or v.user_id is distinct from auth.uid() then
    raise exception 'Only the vehicle owner can restore this vehicle.';
  end if;
  if v.archived_at is not null then
    update public.vehicles set archived_at = null where id = p_vehicle_id returning * into v;
  end if;
  return v;
end;
$$;

create or replace function public.vehicle_members(p_vehicle_id uuid)
returns table (user_id uuid, full_name text, role text)
language sql stable security definer set search_path = '' as $$
  select v.user_id, p.full_name, 'Owner'::text
  from public.vehicles v left join public.profiles p on p.id = v.user_id
  where v.id = p_vehicle_id and v.user_id is not null and public.has_vehicle_access(p_vehicle_id)
  union all
  select s.shared_with, p.full_name, s.role::text
  from public.vehicle_shares s left join public.profiles p on p.id = s.shared_with
  where s."vehicleID" = p_vehicle_id and not s.revoked and public.has_vehicle_access(p_vehicle_id);
$$;
revoke all on function public.vehicle_members(uuid), public.archive_vehicle(uuid), public.restore_vehicle(uuid) from public, anon;
grant execute on function public.vehicle_members(uuid), public.archive_vehicle(uuid), public.restore_vehicle(uuid) to authenticated;

-- An issued JWT may outlive its login. Historical IDs must never grant access on their own.
create function public.has_live_account() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users where id = auth.uid());
$$;
revoke all on function public.has_live_account() from public, anon;
grant execute on function public.has_live_account() to authenticated;
create policy shares_require_live_account on public.vehicle_shares as restrictive
  for all to authenticated using ((select public.has_live_account())) with check ((select public.has_live_account()));
create policy allocations_require_live_account on public.refill_allocations as restrictive
  for select to authenticated using ((select public.has_live_account()));
alter policy vehicle_shares_update_owner_revoke on public.vehicle_shares
  using (shared_by = auth.uid() and public.is_vehicle_owner("vehicleID"))
  with check (shared_by = auth.uid() and revoked and public.is_vehicle_owner("vehicleID"));

-- These readers deliberately bypass RLS so revoked, but still registered, users can audit their spending.
alter function public.my_accepted_refill_total(integer, integer) set schema gasta_private;
alter function public.my_pending_refill_allocations() set schema gasta_private;
alter function public.monthly_budget_analytics(integer, integer) set schema gasta_private;
revoke all on function gasta_private.my_accepted_refill_total(integer, integer),
  gasta_private.my_pending_refill_allocations(), gasta_private.monthly_budget_analytics(integer, integer)
  from public, anon, authenticated;

create function public.my_accepted_refill_total(p_year int, p_month int) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when public.has_live_account() then gasta_private.my_accepted_refill_total(p_year, p_month) else 0 end;
$$;
create function public.my_pending_refill_allocations()
returns table (allocation_id uuid, refill_id uuid, amount numeric, created_by uuid, created_by_name text,
  vehicle_id uuid, brand text, model text, refill_total numeric, occurred_at timestamptz, response_note text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.has_live_account() then return query select * from gasta_private.my_pending_refill_allocations(); end if;
end;
$$;
create function public.monthly_budget_analytics(p_year int, p_month int)
returns table (row_kind text, vehicle_id uuid, brand text, model text, year smallint, nickname text,
  actual_spend numeric, known_attributed_liters numeric, relevant_refill_count bigint, refills_with_liters_count bigint,
  logged_trip_count bigint, logged_distance_km numeric, estimated_trip_cost numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.has_live_account() then return query select * from gasta_private.monthly_budget_analytics(p_year, p_month); end if;
end;
$$;
revoke all on function public.my_accepted_refill_total(integer, integer), public.my_pending_refill_allocations(),
  public.monthly_budget_analytics(integer, integer) from public, anon;
grant execute on function public.my_accepted_refill_total(integer, integer), public.my_pending_refill_allocations(),
  public.monthly_budget_analytics(integer, integer) to authenticated;

-- The delete permission relies on profiles.role; clients may edit profile details, not roles.
revoke insert, update on public.profiles from public, anon, authenticated;
revoke insert (role), update (role) on public.profiles from public, anon, authenticated;
grant insert (id, full_name, email, updated_at), update (id, full_name, email, updated_at)
  on public.profiles to authenticated;

create or replace function public.admin_delete_user(target_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Only admins can delete users.' using errcode = '42501';
  end if;
  if target_user_id = auth.uid() then
    raise exception 'You cannot delete your own admin account.';
  end if;
  delete from auth.users where id = target_user_id;
  if not found then raise exception 'User not found.'; end if;
end;
$$;
revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

commit;

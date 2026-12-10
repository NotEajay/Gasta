-- The INSERT policy used a caller-RLS vehicles query. vehicles_select_shared
-- reads vehicle_shares, which re-enters the INSERT policy and raises 42P17.
-- Use the existing owner predicate behind a narrow SECURITY DEFINER boundary.
-- It returns only whether the authenticated caller owns this exact vehicle;
-- no caller-supplied owner identity or broader vehicle access is trusted.
create or replace function public.is_vehicle_owner(p_vehicle_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.vehicles v
    where v.id = p_vehicle_id and v.user_id = auth.uid()
  );
$$;

revoke all on function public.is_vehicle_owner(uuid) from public, anon;
grant execute on function public.is_vehicle_owner(uuid) to authenticated;

alter policy vehicle_shares_insert_owner on public.vehicle_shares
  with check (
    shared_by = auth.uid()
    and public.is_vehicle_owner("vehicleID")
  );

-- Preserve recipient reads, owner-only revocation, role validation, self-share
-- prevention and the existing restrictive live-account policy.

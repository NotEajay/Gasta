import { notifyBudgetChange } from '@/lib/budgetAlertEvents';
import type { SupabaseClient } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';
import type {
  PendingRefillAllocation,
  RefillAllocation,
  RefillAllocationSummary,
} from '@/types';

/**
 * refill_allocations and its functions come from migrations
 * 20240812000024-25, which have NOT been applied to the live project yet, so
 * the generated Database type does not know them yet. This small standalone
 * schema types exactly what this service touches, keeping every call fully
 * typed without hand-editing the generated file. Delete this adapter once
 * `supabase gen types` has been re-run.
 */
interface AllocationDatabase {
  public: {
    Tables: {
      refill_allocations: {
        Row: RefillAllocation;
        Insert: Partial<RefillAllocation> & { refill_id: string; user_id: string };
        Update: Partial<RefillAllocation>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      save_refill_split: {
        Args: { p_refill_id: string; p_allocations: unknown };
        Returns: RefillAllocation[];
      };
      respond_to_refill_allocation: {
        Args: { p_allocation_id: string; p_accept: boolean; p_note: string | null };
        Returns: RefillAllocation;
      };
      cancel_refill_allocation: {
        Args: { p_allocation_id: string };
        Returns: RefillAllocation;
      };
      refill_allocation_totals: {
        Args: { p_refill_id: string };
        Returns: AllocationTotalsRow[];
      };
      my_pending_refill_allocations: {
        Args: {};
        Returns: PendingRefillAllocation[];
      };
      my_accepted_refill_total: {
        Args: { p_year: number; p_month: number };
        Returns: number;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

/** Raw snake_case shape returned by refill_allocation_totals(). */
type AllocationTotalsRow = {
  reserved: number;
  accepted_total: number;
  pending_total: number;
  unassigned: number;
};

const db = supabase as unknown as SupabaseClient<AllocationDatabase>;

/** PostgREST 40401/42883 = the object is not deployed to the project yet. */
function isMissingObject(error: { code?: string; message: string }, name: string): boolean {
  return (
    error.code === '42883' ||
    error.code === '40401' ||
    (/does not exist|schema cache|could not find/i.test(error.message) && new RegExp(name, 'i').test(error.message))
  );
}

const MISSING = (label: string) =>
  new Error(
    `${label} is unavailable: the Phase 2 refill-split database objects are not deployed yet. Apply migrations 20240812000024 and 20240812000025, then retry.`,
  );

export interface SplitAllocationInput {
  userId: string;
  amount: number;
}

/** Every allocation row for one refill, whatever its status. */
export async function fetchRefillAllocations(refillId: string): Promise<RefillAllocation[]> {
  const { data, error } = await db
    .from('refill_allocations')
    .select('*')
    .eq('refill_id', refillId)
    .order('created_at', { ascending: true });

  if (error) {
    if (isMissingObject(error, 'refill_allocations')) throw MISSING('Allocations');
    throw error;
  }
  return data ?? [];
}

/** One history query for all visible refills; failures must remain distinct from no shares. */
export async function fetchAllocationsForRefills(refillIds: string[]): Promise<RefillAllocation[]> {
  if (refillIds.length === 0) return [];
  const { data, error } = await db.from('refill_allocations').select('*').in('refill_id', refillIds);
  if (error) throw error;
  return data ?? [];
}

/** Server-computed reserved / accepted / pending / unassigned for one refill. */
export async function fetchRefillAllocationSummary(
  refillId: string,
): Promise<RefillAllocationSummary> {
  const { data, error } = await db.rpc('refill_allocation_totals', { p_refill_id: refillId });
  if (error) {
    if (isMissingObject(error, 'refill_allocation_totals')) throw MISSING('Split totals');
    throw error;
  }

  const row = data?.[0];
  return {
    reserved: Number(row?.reserved ?? 0),
    acceptedTotal: Number(row?.accepted_total ?? 0),
    pendingTotal: Number(row?.pending_total ?? 0),
    unassigned: Number(row?.unassigned ?? 0),
  };
}

/**
 * Persist a whole split. The server re-derives eligibility and the total cap,
 * so this is a proposal, not a command.
 */
/**
 * PostgREST returns errors as plain typed objects, NOT `Error` subclasses. That
 * makes `err instanceof Error` false at every `catch`, so callers were silently
 * swapping the real database message for a generic fallback and the actual cause
 * was never visible on screen or in a bug report.
 *
 * Re-throwing as a real `Error` keeps the message (and the PostgREST code) intact
 * for the caller. Only the RPC error fields are included; no auth material is
 * read or attached.
 */
function toRpcError(
  label: string,
  error: { message: string; code?: string; details?: string | null; hint?: string | null },
): Error {
  const parts = [`${label}: ${error.message}`];
  if (error.code) parts.push(`(code ${error.code})`);
  if (error.details) parts.push(`details: ${error.details}`);
  if (error.hint) parts.push(`hint: ${error.hint}`);
  return new Error(parts.join(' '));
}

export async function saveRefillSplit(
  refillId: string,
  allocations: SplitAllocationInput[],
): Promise<RefillAllocation[]> {
  const ids = allocations.map((a) => a.userId);
  if (ids.some((id) => !id)) throw new Error('Each allocation needs a recipient.');
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate allocation recipient.');
  if (allocations.some((a) => !Number.isFinite(a.amount) || a.amount < 0 || (a.amount > 0 && Math.round((a.amount + Number.EPSILON) * 100) === 0))) {
    throw new Error('Allocation amounts cannot be negative or non-finite.');
  }
  const payload = allocations.map((a) => ({ user_id: a.userId, amount: Math.round((a.amount + Number.EPSILON) * 100) / 100 }));

  const { data, error } = await db.rpc('save_refill_split', {
    p_refill_id: refillId,
    p_allocations: payload,
  });

  if (error) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.error('[saveRefillSplit] RPC failed', {
        refillId,
        payload,
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
      });
    }
    if (isMissingObject(error, 'save_refill_split')) throw MISSING('Splitting');
    throw toRpcError('Unable to save the split.', error);
  }
  notifyBudgetChange();
  return data ?? [];
}

/** Only the recipient may call this, and only for their own allocation. */
export async function respondToRefillAllocation(
  allocationId: string,
  accept: boolean,
  note?: string | null,
): Promise<RefillAllocation> {
  const { data, error } = await db.rpc('respond_to_refill_allocation', {
    p_allocation_id: allocationId,
    p_accept: accept,
    p_note: note ?? null,
  });

  if (error) {
    if (isMissingObject(error, 'respond_to_refill_allocation')) {
      throw MISSING('Responding to an allocation');
    }
    throw error;
  }
  notifyBudgetChange();
  return data as unknown as RefillAllocation;
}

/** Withdraw a request that has not been answered yet. */
export async function cancelRefillAllocation(allocationId: string): Promise<RefillAllocation> {
  const { data, error } = await db.rpc('cancel_refill_allocation', {
    p_allocation_id: allocationId,
  });
  if (error) {
    if (isMissingObject(error, 'cancel_refill_allocation')) throw MISSING('Cancelling');
    throw error;
  }
  notifyBudgetChange();
  return data as unknown as RefillAllocation;
}

/** Everything the signed-in user is currently being asked to approve. */
export async function fetchMyPendingAllocations(): Promise<PendingRefillAllocation[]> {
  const { data, error } = await db.rpc('my_pending_refill_allocations');
  if (error) {
    if (isMissingObject(error, 'my_pending_refill_allocations')) {
      throw MISSING('Pending requests');
    }
    throw error;
  }
  return data ?? [];
}

/**
 * ACTUAL refill spending for the signed-in user this month, in pesos.
 *
 * Deliberately kept apart from the existing estimated trip fuel cost: the two
 * are separate financial sources and are never summed here, so nothing double
 * counts. The month comes from the refill's occurred_at, not from when the
 * recipient happened to accept it.
 */
export async function fetchMyAcceptedRefillTotal(year: number, month: number): Promise<number> {
  const { data, error } = await db.rpc('my_accepted_refill_total', {
    p_year: year,
    p_month: month,
  });
  if (error) {
    if (isMissingObject(error, 'my_accepted_refill_total')) throw MISSING('Refill spending');
    throw error;
  }
  return Number(data ?? 0);
}


/** Only allow known, friendly messages to reach the split UI. */
export function splitErrorMessage(error: unknown): string {
  const value = error as { message?: unknown; code?: unknown } | null;
  const message = typeof value?.message === 'string' ? value.message.toLowerCase() : '';
  if (/exceeds|greater than|larger than/.test(message)) return 'Split total is greater than the refill amount.';
  if (/duplicate|appear once/.test(message)) return 'Each person can only appear once in the split.';
  if (/recipient|eligible|no longer has access|invalid input syntax for type uuid/.test(message)) return 'One of the selected people no longer has access to this vehicle. Refresh and try again.';
  if (/voided|refill not found|archived|no longer available/.test(message)) return 'This refill is no longer available for splitting.';
  if (/permission|own share|only.*own|row-level security/.test(message) || value?.code === '42501') return 'You no longer have permission to update this refill.';
  if (/negative|non-finite|valid amount|needs a|incomplete|complete.*split/.test(message)) return 'Complete the split before saving.';
  if (/already been accepted/.test(message)) return 'This share has already been accepted. Refresh the split before making changes.';
  return "We couldn't save the split right now. Please try again.";
}

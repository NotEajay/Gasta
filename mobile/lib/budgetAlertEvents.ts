/** Local invalidation only; the server still decides accepted refill spending. */
const listeners = new Set<() => void>();
export function subscribeBudgetChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function notifyBudgetChange(): void {
  for (const listener of listeners) {
    // A notification must never turn a successfully saved refill into a failure.
    try { listener(); } catch { /* The next foreground check retries. */ }
  }
}

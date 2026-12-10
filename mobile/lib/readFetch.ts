/** Bound database reads so a dropped connection cannot leave a screen busy forever.
 * Writes, authentication and Edge Function calls retain their own existing behavior.
 */
export const fetchWithReadTimeout: typeof fetch = async (input, init) => {
  const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (method !== 'GET' || !new URL(url).pathname.startsWith('/rest/v1/')) return fetch(input, init);
  const signal = init?.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : null);
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 12_000);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw new Error('The request took too long. Check your connection and try again.');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
};

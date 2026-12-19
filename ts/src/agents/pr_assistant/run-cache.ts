/** Tiny async memoization helper: in-flight dedupe with rejection eviction. */
export type RunCache = Map<string, any>;
export function memo<T>(cache: RunCache | undefined, key: string, fn: () => Promise<T>): Promise<T> {
  if (!cache) return fn();
  const hit = cache.get(key);
  if (hit !== undefined) return hit as Promise<T>;
  const p = fn();
  cache.set(key, p);
  p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
  return p;
}

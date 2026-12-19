/** Per-run async memoization: deduplicates in-flight reads and caches settled promises for the run. */
export type Memo = <T>(key: string, fn: () => Promise<T>) => Promise<T>;
export type ClearableMemo = Memo & { clear(): void };

export function makeMemo(): ClearableMemo {
  const cache = new Map<string, Promise<any>>();
  const memo = (<T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key);
    if (hit) return hit as Promise<T>;
    const p = fn().catch((e) => { cache.delete(key); throw e; });
    cache.set(key, p);
    return p;
  }) as ClearableMemo;
  memo.clear = () => cache.clear();
  return memo;
}

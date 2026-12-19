/** Small HTTP helpers shared by the webhook server routes. */
export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers });
export const err = (status: number, detail: string, headers: Record<string, string> = {}) => json({ detail }, status, headers);

export function intParam(u: URL, name: string, d: number, min: number, max: number): number | null {
  const raw = u.searchParams.get(name);
  if (raw === null || raw.trim() === "") return d;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

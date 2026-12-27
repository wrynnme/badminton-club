/**
 * supabase-js reports a failed read as `{ data: null, error }` and does not
 * throw. `data ?? []` therefore turns an outage into "you have nothing here".
 * List pages pass their results through these helpers instead: a failed read
 * throws, and the nearest `error.tsx` takes over.
 */
export class ReadFailedError extends Error {
  constructor(what: string, cause: unknown) {
    super(`read failed: ${what}`, { cause });
    this.name = "ReadFailedError";
  }
}

export function requireRows<T>(what: string, res: { data: T | null; error: unknown }): T {
  if (res.error || res.data === null) throw new ReadFailedError(what, res.error);
  return res.data;
}

/**
 * For `select(…, { count: "exact", head: true })`. A null count means "unknown",
 * not zero: a HEAD reply has no body, so some failures arrive without an `error`.
 */
export function requireCount(what: string, res: { count: number | null; error: unknown }): number {
  if (res.error || res.count === null) throw new ReadFailedError(what, res.error);
  return res.count;
}

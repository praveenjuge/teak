export interface BoundedRows<T> {
  rows: T[];
  /** More rows matched past the limit, so `rows` is not every match. */
  truncated: boolean;
}

/**
 * The only way to read up to `limit` rows (scripts/repo/convex-bounded-reads
 * fails a raw `.take(n)`): it reads one row past the limit, so the result says
 * whether rows were left behind. Page on `truncated`, report it, or drop the
 * rest on purpose.
 */
export const readBounded = async <T>(
  query: { take: (n: number) => Promise<T[]> },
  limit: number
): Promise<BoundedRows<T>> => {
  const rows = await query.take(limit + 1);
  return rows.length > limit
    ? { rows: rows.slice(0, limit), truncated: true }
    : { rows, truncated: false };
};

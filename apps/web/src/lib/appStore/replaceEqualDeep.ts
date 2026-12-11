const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * `next`, keeping every part of `previous` it equals: an answer read again
 * that didn't change keeps its objects, so screens and effects that compare
 * by reference don't run again.
 */
export function replaceEqualDeep<T>(previous: unknown, next: T): T {
  if (previous === next) {
    return next;
  }
  const arrays = Array.isArray(previous) && Array.isArray(next);
  if (!(arrays || (isPlainObject(previous) && isPlainObject(next)))) {
    return next;
  }
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const keys = arrays
    ? [...(next as unknown[]).keys()].map(String)
    : Object.keys(after);
  const beforeKeys = arrays
    ? (previous as unknown[]).length
    : Object.keys(before).length;
  const copy = (arrays ? [] : {}) as Record<string, unknown>;
  let same = 0;
  for (const key of keys) {
    const value = replaceEqualDeep(before[key], after[key]);
    copy[key] = value;
    if (value === before[key] && (key in before || before[key] === undefined)) {
      same += 1;
    }
  }
  return (
    beforeKeys === keys.length && same === keys.length ? previous : copy
  ) as T;
}

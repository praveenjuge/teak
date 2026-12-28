/**
 * A document from the release before, which said `_id` and `_creationTime`:
 * the result a run stored before this one, or the answer of a vault still on
 * it. No run lasts longer than a day, so this can go after January 2, 2027.
 */
export const withCurrentNames = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map(withCurrentNames) as T;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key === "_id" || key === "_creationTime" ? key.slice(1) : key,
      withCurrentNames(field),
    ])
  ) as T;
};

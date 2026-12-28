/**
 * JS codecs and formatters throw on invalid input. Keep shared code synchronous
 * and dependency-free, and let each caller decide how to handle missing output.
 */
export function platformValue<A>(
  read: () => A extends PromiseLike<unknown> ? never : A
): A | undefined {
  // eslint-disable-next-line teak/no-promise-code -- JSON, URI, TextDecoder and Intl expose synchronous exceptions, with no result-returning API.
  try {
    return read();
  } catch {
    return undefined;
  }
}

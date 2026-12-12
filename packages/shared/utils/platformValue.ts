/**
 * JS codecs and formatters throw on invalid input. Keep shared code synchronous
 * and dependency-free, and let each caller decide how to handle missing output.
 */
export function platformValue<A>(
  read: () => A extends PromiseLike<unknown> ? never : A
): A | undefined {
  // biome-ignore lint/plugin/no-promise-code: JSON, URI, TextDecoder and Intl expose synchronous exceptions, with no result-returning API.
  try {
    return read();
  } catch {
    // Invalid input has no decoded value.
  }
}

const HALF_AT_END = /[\uD800-\uDBFF]$/;

/** The first `max` characters of `text`, without half an emoji at the end. */
export function cutText(text: string, max: number): string;
export function cutText(
  text: string | undefined,
  max: number
): string | undefined;
export function cutText(text: string | undefined, max: number) {
  return text?.slice(0, max).replace(HALF_AT_END, "");
}

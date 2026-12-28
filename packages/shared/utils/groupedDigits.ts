/**
 * A whole number with commas between its thousands, "5,000", for English text
 * built while a module loads. `toLocaleString` there makes every start wait
 * for the locale data (about 9 ms in a Worker).
 */
export const groupedDigits = (value: number): string =>
  String(value).replace(/\B(?=(?:\d{3})+$)/gu, ",");

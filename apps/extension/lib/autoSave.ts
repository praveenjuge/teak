/** Where the popup's save of the current page stands. */
export type AutoSaveState =
  | "idle"
  | "loading"
  | "success"
  | "error"
  | "invalid-url"
  | "duplicate";

/** The popup waits this long for the tab before it reads it. */
export const TAB_READ_DELAY_MS = 300;

const INVALID_URL_PATTERNS = [
  /^chrome:/,
  /^chrome-extension:/,
  /^about:/,
  /^data:/,
  /^javascript:/,
  /^file:/,
  /^moz-extension:/,
  /^edge-extension:/,
];

/** Whether the popup can save a tab's address as a link. */
export const isValidUrl = (url: string): boolean => {
  if (!url) {
    return false;
  }
  for (const pattern of INVALID_URL_PATTERNS) {
    if (pattern.test(url)) {
      return false;
    }
  }
  return url.startsWith("http://") || url.startsWith("https://");
};

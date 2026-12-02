/**
 * The oldest Apple and Android app versions the backend still serves. An app
 * below its minimum shows an "Update Teak" screen instead of signing in or
 * syncing. The apps read these from `auth:getAuthMode`.
 *
 * The defaults block nothing; raise one with MINIMUM_APPLE_APP_VERSION or
 * MINIMUM_ANDROID_APP_VERSION on the deployment.
 */
export interface MinimumAppVersions {
  android: string;
  apple: string;
}

export const DEFAULT_MINIMUM_APP_VERSIONS: MinimumAppVersions = {
  android: "1.0.0",
  apple: "1.0.0",
};

const VERSION_PATTERN = /^\d{1,6}(?:\.\d{1,6}){0,3}$/;

/** "1.0.97" → [1, 0, 97]; null for anything but 1–4 dot-separated numbers. */
export const parseAppVersion = (value: string): number[] | null => {
  const trimmed = value.trim();
  return VERSION_PATTERN.test(trimmed) ? trimmed.split(".").map(Number) : null;
};

/**
 * True only when both versions read and `current` is older than `minimum`.
 * Missing parts count as 0, so "1.0" equals "1.0.0". A version that doesn't
 * read never blocks the app.
 */
export const isAppVersionBelow = (
  current: string,
  minimum: string
): boolean => {
  const have = parseAppVersion(current);
  const need = parseAppVersion(minimum);
  if (!(have && need)) {
    return false;
  }
  for (let index = 0; index < Math.max(have.length, need.length); index++) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0);
    if (difference !== 0) {
      return difference < 0;
    }
  }
  return false;
};

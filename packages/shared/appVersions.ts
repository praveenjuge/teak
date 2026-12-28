/**
 * The oldest Apple and Android app versions the backend still serves. An app
 * below its minimum shows an "Update Teak" screen instead of signing in or
 * syncing. The apps read these from `GET /v1/auth/config`, and builds older than
 * 1.1.0 from `POST /app/auth/getAuthMode`.
 *
 * The backend no longer serves what builds older than the defaults call; block
 * later ones with MINIMUM_APPLE_APP_VERSION or
 * MINIMUM_ANDROID_APP_VERSION on the deployment.
 */
export interface MinimumAppVersions {
  android: string;
  apple: string;
}

export const DEFAULT_MINIMUM_APP_VERSIONS: MinimumAppVersions = {
  android: "1.1.0",
  apple: "1.1.0",
};

const VERSION_PART = /^\d{1,6}$/;
const MAX_VERSION_PARTS = 4;

export const parseAppVersion = (value: string): number[] | null => {
  const parts = value.trim().split(".");
  if (
    parts.length > MAX_VERSION_PARTS ||
    !parts.every((part) => VERSION_PART.test(part))
  ) {
    return null;
  }
  return parts.map(Number);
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
  return sortKey(have) < sortKey(need);
};

const sortKey = (parts: number[]): string =>
  [...parts, 0, 0, 0]
    .slice(0, MAX_VERSION_PARTS)
    .map((part) => String(part).padStart(6, "0"))
    .join(".");

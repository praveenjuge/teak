import { Data, Result } from "effect";

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:"]);

export function isSafeExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (!URL.canParse(trimmed)) {
    return false;
  }
  const parsed = new URL(trimmed);
  return SAFE_URL_PROTOCOLS.has(parsed.protocol);
}

export function sanitizeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return;
  }
  const trimmed = value.trim();
  return isSafeExternalUrl(trimmed) ? trimmed : undefined;
}

export function getSafeUrlHostname(value: unknown): string | undefined {
  const safe = sanitizeExternalUrl(value);
  if (!safe) {
    return;
  }
  return new URL(safe).hostname;
}

export class UnsafeUrlError extends Data.TaggedError("UnsafeUrlError")<{
  readonly message: string;
}> {
  constructor(message = "URL must use the http or https scheme") {
    super({ message });
  }
}

/** The trimmed URL, `undefined` for a blank one, or a refusal. */
export const checkExternalUrl = (
  value: string | null | undefined
): Result.Result<string | undefined, UnsafeUrlError> => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return Result.succeed(undefined);
  }
  return isSafeExternalUrl(trimmed)
    ? Result.succeed(trimmed)
    : Result.fail(new UnsafeUrlError());
};

/** `checkExternalUrl` for code that isn't an Effect: throws the refusal. */
export const assertSafeExternalUrl = (
  value: string | null | undefined
): string | undefined => Result.getOrThrow(checkExternalUrl(value));

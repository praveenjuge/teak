import { sha256Hex } from "@teak/files-protocol";
import type { BearerCredentialKind } from "./shared/bearer";
import {
  ignoreTelemetryError,
  ignoreTelemetryErrorAsync,
} from "./shared/telemetry";

const REASON_PATTERN = /[^a-z0-9_]+/gu;

const normalizeMonitoringReason = (value: unknown): string => {
  if (typeof value !== "string") {
    return "unknown";
  }
  const reason = value
    .toLowerCase()
    .replace(REASON_PATTERN, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 48);
  return reason || "unknown";
};

export const hashMonitoringSubject = async (
  subject: string
): Promise<string> => {
  const hex = (await sha256Hex(subject)).slice(0, 16);
  return `s_${hex}`;
};

export type ResolverVerification =
  | { kind: "session"; emailVerified: boolean }
  | { kind: "connect" }
  | { kind: "stored" };

export type ResolverDenialReason =
  | "missing_mapping"
  | "duplicate_mapping"
  | "deleted_user"
  | "workos_deleted_user"
  | "deleting_user"
  | "verify_email";

export const logResolverDenial = async (input: {
  reason: ResolverDenialReason;
  verification: ResolverVerification;
  workosUserId: string;
}): Promise<boolean> =>
  ignoreTelemetryErrorAsync(async () => {
    console.warn("identity_resolver_denial", {
      provider: "workos",
      reason: normalizeMonitoringReason(input.reason),
      verification: input.verification.kind,
      emailVerified:
        input.verification.kind === "session"
          ? input.verification.emailVerified === true
          : null,
      subject: await hashMonitoringSubject(input.workosUserId),
    });
  });

/**
 * One line per owner Convex resolves for a call: the account (hashed, as
 * denials are), how it signed in, and whether it moved to Cloudflare, with
 * the plain Teak user ID only then. Convex's log stream carries these to
 * PostHog Logs, where the daily Convex report counts accounts and an alert
 * fires on a moved one (`.agents/runbooks/account-moves.md`).
 */
export const OWNER_CALL_LOG = "convex_owner_call";

export const logOwnerCall = (input: {
  moved: boolean;
  teakUserId: string;
  verification: ResolverVerification;
}): Promise<boolean> =>
  ignoreTelemetryErrorAsync(async () => {
    // One string, so the log stream's message is `convex_owner_call {json}`.
    const fields = {
      account: await hashMonitoringSubject(input.teakUserId),
      moved: input.moved,
      verification: input.verification.kind,
      ...(input.moved ? { teakUserId: input.teakUserId } : {}),
    };
    console.log(`${OWNER_CALL_LOG} ${JSON.stringify(fields)}`);
  });

export type PublicApiAuthReason =
  | "ok"
  | "missing_bearer"
  | "malformed_credential"
  | "invalid_credential"
  | "expired_token"
  | "invalid_token"
  | "jwks_unavailable"
  | "issuer_unconfigured"
  | "resource_unconfigured"
  | "rate_limited"
  | "invalid_auth_rate_limited"
  | "rate_limit_contention"
  | "internal_error"
  | `owner_${string}`;

export interface PublicApiAuthOutcome {
  check: "gate" | "request";
  credential: BearerCredentialKind;
  reason: PublicApiAuthReason;
  status: number;
  surface: "rest" | "mcp";
}

export const logPublicApiAuthOutcome = (
  outcome: PublicApiAuthOutcome
): boolean =>
  ignoreTelemetryError(() => {
    console.log("public_api_auth_outcome", {
      surface: outcome.surface,
      check: outcome.check,
      status: outcome.status,
      credential: outcome.credential,
      reason: normalizeMonitoringReason(outcome.reason),
    });
  });

import type { V1Result } from "@teak/api/operations";

/** `name` is the server's English name, shown when `agent` is missing. */
export type DeviceSession = V1Result<"listSessions">["items"][number];

export interface ConnectionTarget {
  consentId: string;
}

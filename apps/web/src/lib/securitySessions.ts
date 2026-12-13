import type { V1Result } from "@teak/api/operations";

export type DeviceSession = V1Result<"listSessions">["items"][number];

export interface ConnectionTarget {
  consentId: string;
}

import type { api, FunctionResult } from "@teak/shared/appApi";

/** `name` is the server's English name, shown when `agent` is missing. */
export type DeviceSession = FunctionResult<
  typeof api.securitySessions.listAuthkitSessions
>["page"][number];

export interface ConnectionTarget {
  consentId: string;
}

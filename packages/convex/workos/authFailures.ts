import { readResponseTextWithinLimit } from "../shared/boundedResponse";
import {
  type AuthFailure,
  parseWorkosAuthFailure,
  WORKOS_EVENTS_MAX_PAGES,
  WORKOS_EVENTS_PAGE_LIMIT,
  WORKOS_FAILED_EVENTS,
} from "../shared/workosAuthFailures";
import { workosRequest } from "./client";

export {
  type AuthFailure,
  type DeviceOs,
  deviceOs,
} from "../shared/workosAuthFailures";

/** Failed sign-ins WorkOS recorded from `rangeStart` up to `rangeEnd`. */
export async function listWorkosAuthFailures(
  rangeStart: Date,
  rangeEnd: Date
): Promise<AuthFailure[]> {
  const failures: AuthFailure[] = [];
  let after: string | undefined;
  for (let page = 0; page < WORKOS_EVENTS_MAX_PAGES; page += 1) {
    // WorkOS takes either `range_start` or an `after` cursor, not both.
    const response = await workosRequest("/events", {
      query: {
        events: WORKOS_FAILED_EVENTS,
        limit: String(WORKOS_EVENTS_PAGE_LIMIT),
        range_end: rangeEnd.toISOString(),
        ...(after ? { after } : { range_start: rangeStart.toISOString() }),
      },
    });
    if (!response.ok) {
      throw new Error(`workos_events_${response.status}`);
    }
    const body = await readResponseTextWithinLimit(response, 1024 * 1024);
    const payload = body
      ? (JSON.parse(body) as {
          data?: unknown;
          list_metadata?: { after?: unknown };
        })
      : null;
    if (!Array.isArray(payload?.data)) {
      throw new Error("workos_events_invalid");
    }
    for (const event of payload.data) {
      const failure = parseWorkosAuthFailure(event);
      if (failure) {
        failures.push(failure);
      }
    }
    const next = payload.list_metadata?.after;
    if (
      typeof next !== "string" ||
      !next ||
      next === after ||
      payload.data.length < WORKOS_EVENTS_PAGE_LIMIT
    ) {
      break;
    }
    after = next;
  }
  return failures;
}

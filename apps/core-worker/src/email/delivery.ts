import type { InboundEmailPayload } from "@teak/shared/inboundEmail";
import { Data, Effect } from "effect";
import type { BackendInbound, Deps, InboundAnswer } from "./types";

// Calls to the backend's `InboundEmail` entrypoint over the `BACKEND_INBOUND`
// service binding. A message is retried a few times here; when the backend still
// can't take it, the handler fails so the sending server tries again later
// (Email Routing tells it to). The backend keeps a receipt per message, so a
// retry never saves it twice.

export const INGEST_RETRY_DELAYS_MS = [1000, 3000];
export const FINALIZE_RETRY_DELAYS_MS = [1000];

export interface PlannedUpload {
  fileKey: string;
  index: number;
}

export type IngestResult =
  | {
      kind: "accepted";
      receiptKey: string | null;
      status: string;
      uploads: PlannedUpload[];
    }
  | { kind: "unknown_sender" };

/** The backend can't take the message now: the sender should retry later. */
export class DeliveryError extends Data.TaggedError("DeliveryError")<{
  readonly message: string;
}> {}

export const isTransientStatus = (status: number): boolean =>
  status >= 500 || status === 408 || status === 429;

const isUpload = (value: unknown): value is PlannedUpload => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const { fileKey, index } = value as Record<string, unknown>;
  return (
    typeof fileKey === "string" &&
    fileKey.length > 0 &&
    typeof index === "number" &&
    Number.isSafeInteger(index)
  );
};

const recordOf = (body: unknown): Record<string, unknown> =>
  (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

/** The backend's answer for a saved message. */
const acceptedResult = (body: unknown): IngestResult => {
  const record = recordOf(body);
  const receiptKey =
    typeof record.receiptKey === "string" && record.receiptKey
      ? record.receiptKey
      : null;
  return {
    kind: "accepted",
    receiptKey,
    status: typeof record.status === "string" ? record.status : "saved",
    uploads:
      receiptKey && Array.isArray(record.uploads)
        ? record.uploads.filter(isUpload)
        : [],
  };
};

/** One backend call; `null` when the binding itself failed (unreachable). */
const tryCall = (
  call: () => Promise<InboundAnswer>
): Effect.Effect<InboundAnswer | null> =>
  Effect.tryPromise(call).pipe(Effect.orElseSucceed(() => null));

/** Waits before a retry; `deps.sleep` so tests skip the wait. */
export const pause = (
  { sleep }: Deps,
  delays: readonly number[],
  attempt: number
) => {
  if (attempt <= 0) {
    return Effect.void;
  }
  const delay = delays[attempt - 1] ?? 0;
  return sleep ? Effect.promise(() => sleep(delay)) : Effect.sleep(delay);
};

export const ingestEmail = Effect.fn("email.ingest")(function* (
  deps: Deps,
  inbound: BackendInbound,
  payload: InboundEmailPayload
) {
  let lastProblem = "inbound_unreachable";
  for (let attempt = 0; attempt <= INGEST_RETRY_DELAYS_MS.length; attempt++) {
    yield* pause(deps, INGEST_RETRY_DELAYS_MS, attempt);
    const answer = yield* tryCall(() => inbound.ingest(payload));
    if (!answer) {
      lastProblem = "inbound_unreachable";
      continue;
    }
    if (answer.status === 200) {
      return acceptedResult(answer.body);
    }
    if (answer.status === 404) {
      if (recordOf(answer.body).error === "unknown_sender") {
        return { kind: "unknown_sender" } satisfies IngestResult;
      }
      return yield* new DeliveryError({ message: "inbound_status_404" });
    }
    if (answer.status >= 500) {
      lastProblem = `inbound_status_${answer.status}`;
      continue;
    }
    return yield* new DeliveryError({
      message: `inbound_status_${answer.status}`,
    });
  }
  return yield* new DeliveryError({ message: lastProblem });
});

/** Asks the backend to make the attachment's card; answers its outcome. */
export const finalizeAttachment = Effect.fn("email.finalizeAttachment")(
  function* (
    deps: Deps,
    inbound: BackendInbound,
    request: {
      fileKey: string;
      index: number;
      receiptKey: string;
      size: number;
    }
  ) {
    const body = { v: 1, ...request };
    let outcome = "unreachable";
    for (
      let attempt = 0;
      attempt <= FINALIZE_RETRY_DELAYS_MS.length;
      attempt++
    ) {
      yield* pause(deps, FINALIZE_RETRY_DELAYS_MS, attempt);
      const answer = yield* tryCall(() => inbound.attachment(body));
      if (!answer) {
        outcome = "unreachable";
        continue;
      }
      if (answer.status === 200 || answer.status === 202) {
        const { status } = recordOf(answer.body);
        return typeof status === "string" ? status : "saved";
      }
      outcome = `status_${answer.status}`;
      if (!isTransientStatus(answer.status)) {
        return outcome;
      }
    }
    return outcome;
  }
);

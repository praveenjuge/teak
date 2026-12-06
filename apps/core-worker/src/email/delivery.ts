import type { InboundEmailPayload } from "@teak/files-protocol";
import type { BackendInbound, Deps, InboundAnswer } from "./types";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Calls to the backend's `InboundEmail` entrypoint over the `BACKEND_INBOUND`
// service binding. A message is retried a few times here; when the backend still
// can't take it, the handler throws so the sending server tries again later
// (Email Routing tells it to). The backend keeps a receipt per message, so a
// retry never saves it twice.

export const INGEST_RETRY_DELAYS_MS = [1000, 3000];
export const FINALIZE_RETRY_DELAYS_MS = [1000];

export interface PlannedUpload {
  fileKey: string;
  index: number;
  uploadUrl: string;
}

export type IngestResult =
  | {
      kind: "accepted";
      receiptKey: string | null;
      status: string;
      uploads: PlannedUpload[];
    }
  | { kind: "unknown_sender" };

export class DeliveryError extends Error {}

export const isTransientStatus = (status: number): boolean =>
  status >= 500 || status === 408 || status === 429;

const isUpload = (value: unknown): value is PlannedUpload => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const { fileKey, index, uploadUrl } = value as Record<string, unknown>;
  if (
    !(
      typeof fileKey === "string" &&
      typeof uploadUrl === "string" &&
      typeof index === "number" &&
      Number.isSafeInteger(index)
    )
  ) {
    return false;
  }
  try {
    const url = new URL(uploadUrl);
    // Plain http only to this machine: the local E2E stack's Core Worker.
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
    );
  } catch {
    return false;
  }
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

const tryCall = async (
  call: () => Promise<InboundAnswer>
): Promise<InboundAnswer | null> => {
  try {
    return await call();
  } catch {
    return null;
  }
};

export const ingestEmail = async (
  deps: Deps,
  inbound: BackendInbound,
  payload: InboundEmailPayload
): Promise<IngestResult> => {
  let lastProblem = "inbound_unreachable";
  for (let attempt = 0; attempt <= INGEST_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await deps.sleep(INGEST_RETRY_DELAYS_MS[attempt - 1] ?? 0);
    }
    const answer = await tryCall(() => inbound.ingest(payload));
    if (!answer) {
      lastProblem = "inbound_unreachable";
      continue;
    }
    if (answer.status === 200) {
      return acceptedResult(answer.body);
    }
    if (answer.status === 404) {
      if (recordOf(answer.body).error === "unknown_sender") {
        return { kind: "unknown_sender" };
      }
      throw new DeliveryError("inbound_status_404");
    }
    if (answer.status >= 500) {
      lastProblem = `inbound_status_${answer.status}`;
      continue;
    }
    throw new DeliveryError(`inbound_status_${answer.status}`);
  }
  throw new DeliveryError(lastProblem);
};

export const finalizeAttachment = async (
  deps: Deps,
  inbound: BackendInbound,
  request: { fileKey: string; index: number; receiptKey: string; size: number }
): Promise<string> => {
  const body = { v: 1, ...request };
  let outcome = "unreachable";
  for (let attempt = 0; attempt <= FINALIZE_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await deps.sleep(FINALIZE_RETRY_DELAYS_MS[attempt - 1] ?? 0);
    }
    const answer = await tryCall(() => inbound.attachment(body));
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
};

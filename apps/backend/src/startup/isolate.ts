// Whether this isolate has done any work yet. The first thing to run in a new
// isolate waited for the whole Worker to load, and nothing inside it can time
// that wait: a Worker's clock stands still while modules load. So the first
// taker is told, and marks its request (src/telemetry/requestTiming.ts).

let fresh = true;

/** True once per isolate, for whatever runs in it first. */
export const takeIsolateStart = (): boolean => {
  const first = fresh;
  fresh = false;
  return first;
};

/** Makes the isolate new again (tests). */
export const resetIsolateStart = (): void => {
  fresh = true;
};

// How an answer says what it waited for: `Server-Timing` entries that name
// the start and carry no duration.

export type VaultStart = "isolate" | "object";

export const WORKER_START = "worker;desc=start";

const VAULT_START: Record<VaultStart, string> = {
  isolate: "vault;desc=start",
  object: "vault;desc=wake",
};

export const vaultStartHeader = (start: VaultStart): [string, string] => [
  "Server-Timing",
  VAULT_START[start],
];

export const vaultStartOf = (response: Response): VaultStart | undefined => {
  const timing = response.headers.get("Server-Timing");
  if (timing?.includes(VAULT_START.isolate)) {
    return "isolate";
  }
  return timing?.includes(VAULT_START.object) ? "object" : undefined;
};

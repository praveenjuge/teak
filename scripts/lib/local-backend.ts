/**
 * The local stacks' token for the backend's `/internal` routes (the dev
 * seeds). A local value only: the deployed Worker has none unless one is
 * put. Kept apart from `dev/local-stack/coreWorker.ts` so E2E specs, which
 * load under Node, can read it.
 */
export const LOCAL_ADMIN_TOKEN = "teak-api-local-admin-token-0001";

export interface DevSeedRequest {
  /** An http(s) origin some packs point their links at (`dead-links`). */
  origin?: string;
  /** A seed pack the backend knows (apps/core-worker/src/backend/devSeed/packs.ts). */
  pack: string;
  /** Which page of a paged pack (`ordering`); 0 by default. */
  page?: number;
  workosUserId: string;
}

/**
 * Seeds a dev pack into a local account through the backend's
 * `POST /internal/dev/seed`, which a local stack alone answers. The account
 * must exist: sign in with it once first (`waitForTeakAccount`).
 */
export const seedDevPack = async (
  apiOrigin: string,
  request: DevSeedRequest
): Promise<{ cards: number; status: "already_seeded" | "seeded" }> => {
  // The local stack's own API origin and a fixed path.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(
    `${apiOrigin.replace(/\/$/u, "")}/internal/dev/seed`,
    {
      body: JSON.stringify(request),
      headers: {
        Authorization: `Bearer ${LOCAL_ADMIN_TOKEN}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  );
  const body = (await response.json().catch(() => ({}))) as {
    cards?: number;
    error?: string;
    status?: "already_seeded" | "seeded";
  };
  if (!(response.ok && body.status)) {
    throw new Error(
      `Seeding ${request.pack} answered ${response.status}: ${body.error ?? "no error given"}`
    );
  }
  return { cards: body.cards ?? 0, status: body.status };
};

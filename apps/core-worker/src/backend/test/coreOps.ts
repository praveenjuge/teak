import type { CoreOpAnswer } from "../background/core";

interface FetchFake {
  fetch: (url: string, init: RequestInit) => Response | Promise<Response>;
}

/**
 * A `CORE` fake built from one that answers HTTP: each op reaches its
 * `fetch` as a POST of `{ op, params, version }`, and the response becomes
 * the op's answer. Its `fetch` stays for stored files and health.
 */
export const coreOps = <F extends FetchFake>(fake: F) => ({
  ...fake,
  run: async (body: unknown): Promise<CoreOpAnswer> => {
    const response = await fake.fetch("https://core-worker/ops", {
      body: JSON.stringify(body),
      method: "POST",
    });
    return { envelope: await response.json(), status: response.status };
  },
});

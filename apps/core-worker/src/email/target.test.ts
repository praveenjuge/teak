import { describe, expect, test } from "bun:test";
import {
  fakeDeps,
  fixture,
  json,
  messageOf,
  TEST_ENV,
} from "../test/emailSupport";
import { handleEmail } from "./index";
import type { InboundAnswer, TeakApiInbound } from "./types";

// Save by email goes to teak-api wherever the deployment binds its
// `InboundEmail` entrypoint (production, the local stack); a deployment
// without it (self-host, development) posts to Convex.

/** teak-api's entrypoint, answering what each call is given. */
const fakeTeakApi = (
  answers: {
    attachment?: (request: unknown) => InboundAnswer;
    ingest?: (payload: unknown) => InboundAnswer;
  } = {}
) => {
  const ingested: unknown[] = [];
  const finalized: unknown[] = [];
  const inbound: TeakApiInbound = {
    ingest: (payload) => {
      ingested.push(payload);
      return Promise.resolve(
        answers.ingest?.(payload) ?? {
          status: 200,
          body: { receiptKey: null, status: "saved", uploads: [] },
        }
      );
    },
    attachment: (request) => {
      finalized.push(request);
      return Promise.resolve(
        answers.attachment?.(request) ?? {
          status: 200,
          body: { cardId: "card", status: "saved" },
        }
      );
    },
  };
  return { finalized, inbound, ingested };
};

describe("handleEmail on teak-api", () => {
  const env = (inbound: TeakApiInbound) => ({
    ...TEST_ENV,
    TEAK_API_INBOUND: inbound,
  });

  test("a teak-api that takes no writes makes the sender retry", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const teakApi = fakeTeakApi({
      ingest: () => ({ status: 501, body: { error: "not_served" } }),
    });
    await expect(
      handleEmail(
        message,
        env(teakApi.inbound),
        fakeDeps(() => json(200, {})).deps
      )
    ).rejects.toThrow("convex_status_501");
    expect(teakApi.ingested).toHaveLength(3);
  });
});

import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { backgroundContext } from "../backend/background/context";
import type { Env } from "../backend/env";
import { coreOps } from "../backend/test/coreOps";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../backend/test/vaultScenario";
import { documents } from "../backend/test/writeCalls";
import * as vault from "../backend/vault/schema";
import { filesSuccessEnvelope } from "../protocol";
import {
  type InboundCall,
  serveInboundAttachment,
  serveInboundEmail,
  serveInboundInVault,
} from "./serve";

// Save by email in the backend, as the Core Worker's email handler calls it
// over `BACKEND_INBOUND`: the sender found in D1, the email saved in its
// vault with a receipt, and an attachment the Core Worker stored made a card,
// with the Core Worker faked behind `CORE`.

let world: Scenario;
let ops: { op: string; params: any }[];

const respond = (init: RequestInit): Response => {
  const { op, params } = JSON.parse(String(init.body));
  ops.push({ op, params });
  return Response.json(
    filesSuccessEnvelope(
      "test",
      op === "finalize-upload"
        ? {
            destinationKey: params.destinationKey,
            sourceEtag: "e",
            storedEtag: "e",
            storedFileSize: 3016,
            storedMimeType: "application/pdf",
          }
        : {}
    )
  );
};

const core = coreOps({
  fetch: (_url: string, init: RequestInit) => Promise.resolve(respond(init)),
});

const env = (extra: Partial<Env> = {}) => {
  const value = {
    ...world.env,
    CORE: core,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: (teakUserId: string) => ({
        serveInbound: (call: InboundCall) =>
          Effect.runPromise(
            serveInboundInVault(
              backgroundContext(world.writeStores, value, teakUserId),
              call
            )
          ),
      }),
    },
    ...extra,
  } as unknown as Env;
  return value;
};

const settings = (enabled: boolean) =>
  doc("inboundEmailSettings", {
    userId: TEAK_USER,
    enabled,
    createdAt: 1,
    updatedAt: 1,
  });

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      ops = [];
      yield* world.put("users", [userDoc()]);
      yield* world.put("inboundEmailSettings", [settings(true)]);
    })
  )
);

const email = (fields: Record<string, unknown> = {}) => ({
  v: 1,
  from: "Reader@Example.com",
  messageId: "<trip-1@mail.example.org>",
  date: "Tue, 14 Oct 2026 09:30:00 +0000",
  subject: "Fwd: notes from the trip",
  text: "We leave at eight and walk the ridge before lunch.",
  html: null,
  attachments: [],
  ...fields,
});

const events = () =>
  documents(world, vault.workflowDispatches)
    .map((row) => row.params as any)
    .filter((params) => params?.event?.startsWith("email_"))
    .map((params) => [
      params.event,
      params.properties.outcome ?? params.properties.reason,
    ]);

describe("an email from a sender with Save by email on", () => {
  it.live("delivered again, is answered from its receipt and saved once", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => serveInboundEmail(env(), email()));
      const again = yield* Effect.promise(() =>
        serveInboundEmail(env(), email())
      );
      expect(again).toEqual({
        status: 200,
        body: { receiptKey: null, status: "duplicate", uploads: [] },
      });
      expect(documents(world, vault.cards)).toHaveLength(1);
    })
  );

  it.live("a file Teak won't take is skipped, the rest saved", () =>
    Effect.gen(function* () {
      const answer = yield* Effect.promise(() =>
        serveInboundEmail(
          env(),
          email({
            attachments: [
              {
                fileName: "setup.exe",
                index: 0,
                mimeType: "application/x-msdownload",
                size: 10,
              },
            ],
          })
        )
      );
      expect(answer.body).toMatchObject({ status: "saved", uploads: [] });
      expect(events()).toContainEqual(["email_attachment_skipped", "format"]);
    })
  );
});

describe("an email Teak won't save", () => {
  it.live("from an address no account signs in with is refused", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.promise(() =>
          serveInboundEmail(env(), email({ from: "someone@example.org" }))
        )
      ).toEqual({ status: 404, body: { error: "unknown_sender" } });
      expect(documents(world, vault.cards)).toEqual([]);
    })
  );

  it.live("from an account with Save by email off is refused", () =>
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      yield* world.put("inboundEmailSettings", [settings(false)]);
      expect(
        (yield* Effect.promise(() => serveInboundEmail(env(), email()))).status
      ).toBe(404);
    })
  );

  it.live("from an unverified address is refused", () =>
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc({ emailVerified: false })]);
      yield* world.put("inboundEmailSettings", [settings(true)]);
      expect(
        (yield* Effect.promise(() => serveInboundEmail(env(), email()))).status
      ).toBe(404);
    })
  );

  it.live("that isn't a message is refused as invalid", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.promise(() => serveInboundEmail(env(), { v: 2 }))
      ).toEqual({
        status: 400,
        body: { error: "invalid_payload" },
      });
    })
  );

  it.live("an attachment no receipt holds is unknown", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.promise(() =>
          serveInboundAttachment(env(), {
            v: 1,
            receiptKey: `${TEAK_USER}:nope`,
            index: 0,
            fileKey: "k",
          })
        )
      ).toEqual({ status: 404, body: { error: "unknown_attachment" } });
    })
  );
});

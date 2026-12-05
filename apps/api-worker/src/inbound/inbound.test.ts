import { beforeEach, describe, expect, test } from "bun:test";
import { filesSuccessEnvelope } from "@teak/files-protocol";
import { backgroundContext } from "../background/context";
import type { Env } from "../env";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import {
  type InboundCall,
  serveInboundAttachment,
  serveInboundEmail,
  serveInboundInVault,
} from "./serve";

// Save by email on teak-api, as the Core Worker's email handler calls it
// over `TEAK_API_INBOUND`: the sender found in D1, the email saved in its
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

const core = {
  fetch: (_url: string, init: RequestInit) => Promise.resolve(respond(init)),
} as unknown as Fetcher;

const env = (extra: Partial<Env> = {}) => {
  const value = {
    ...world.env,
    CORE: core,
    GLOBAL_DB: world.d1,
    TEAK_API_SERVES_WRITES: "true",
    USER_VAULT: {
      getByName: (teakUserId: string) => ({
        serveInbound: (call: InboundCall) =>
          serveInboundInVault(
            backgroundContext(world.writeStores, value, teakUserId),
            call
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

beforeEach(async () => {
  world = await scenario();
  ops = [];
  await world.put("users", [userDoc()]);
  await world.put("inboundEmailSettings", [settings(true)]);
});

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

const settingsRow = async () =>
  (await world.stores.global.query.inboundEmailSettings.findMany())[0];

const events = () =>
  documents(world, vault.workflowDispatches)
    .map((row) => row.params as any)
    .filter((params) => params?.event?.startsWith("email_"))
    .map((params) => [
      params.event,
      params.properties.outcome ?? params.properties.reason,
    ]);

describe("an email from a sender with Save by email on", () => {
  test("becomes a text card tagged email, with a receipt", async () => {
    const answer = await serveInboundEmail(env(), email());
    expect(answer).toEqual({
      status: 200,
      body: { receiptKey: null, status: "saved", uploads: [] },
    });
    const [card] = documents(world, vault.cards);
    expect(card).toMatchObject({
      type: "text",
      tags: ["email"],
      metadata: { source: "email" },
    });
    expect(card?.content).toContain("walk the ridge");
    const [receipt] = documents(world, vault.inboundEmailReceipts);
    expect(receipt).toMatchObject({
      outcome: "saved",
      cardIds: [card?._id],
      userId: TEAK_USER,
    });
    expect((await settingsRow())?.lastReceivedAt).toBeNumber();
    expect(events()).toEqual([["email_received", "saved"]]);
  });

  test("delivered again, is answered from its receipt and saved once", async () => {
    await serveInboundEmail(env(), email());
    const again = await serveInboundEmail(env(), email());
    expect(again).toEqual({
      status: 200,
      body: { receiptKey: null, status: "duplicate", uploads: [] },
    });
    expect(documents(world, vault.cards)).toHaveLength(1);
  });

  test("with an attachment, gets a signed upload and the stored file becomes a card", async () => {
    const answer = await serveInboundEmail(
      env(),
      email({
        attachments: [
          {
            fileName: "itinerary.pdf",
            index: 1,
            mimeType: "application/pdf",
            size: 3016,
          },
        ],
      })
    );
    expect(answer.status).toBe(200);
    const body = answer.body as any;
    expect(body.receiptKey).toStartWith(`${TEAK_USER}:`);
    const [upload] = body.uploads;
    expect(upload.index).toBe(1);
    expect(upload.uploadUrl).toStartWith(
      `${world.env.FILES_BASE}/__upload/v1/`
    );
    const owned =
      await world.stores.global.query.accountStorageObjects.findMany();
    expect(owned.map((row) => row.key)).toEqual([upload.fileKey]);

    const request = {
      v: 1,
      receiptKey: body.receiptKey,
      index: 1,
      fileKey: upload.fileKey,
      size: 3016,
    };
    const finalized = await serveInboundAttachment(env(), request);
    expect(finalized.status).toBe(200);
    const { cardId } = finalized.body as { cardId: string };
    expect(finalized.body).toEqual({ cardId, status: "saved" });
    expect(ops.map((op) => op.op)).toEqual(["finalize-upload"]);
    const attachment = documents(world, vault.cards).find(
      (card) => card._id === cardId
    );
    expect(attachment).toMatchObject({
      type: "document",
      tags: ["email"],
      metadata: { source: "email" },
      fileMetadata: { fileName: "itinerary.pdf", fileSize: 3016 },
    });
    expect(attachment?.fileKey).toContain("email-");
    const [receipt] = documents(world, vault.inboundEmailReceipts);
    expect(receipt?.cardIds).toContain(cardId);
    expect(receipt?.pendingAttachments[0]).toMatchObject({
      state: "done",
      cardId,
    });

    // A retry of the same finalize keeps its card.
    expect(await serveInboundAttachment(env(), request)).toEqual(finalized);
    expect(documents(world, vault.cards)).toHaveLength(2);
  });

  test("a file Teak won't take is skipped, the rest saved", async () => {
    const answer = await serveInboundEmail(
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
    );
    expect(answer.body).toMatchObject({ status: "saved", uploads: [] });
    expect(events()).toContainEqual(["email_attachment_skipped", "format"]);
  });
});

describe("an email Teak won't save", () => {
  test("from an address no account signs in with is refused", async () => {
    expect(
      await serveInboundEmail(env(), email({ from: "someone@example.org" }))
    ).toEqual({ status: 404, body: { error: "unknown_sender" } });
    expect(documents(world, vault.cards)).toEqual([]);
  });

  test("from an account with Save by email off is refused", async () => {
    world = await scenario();
    await world.put("users", [userDoc()]);
    await world.put("inboundEmailSettings", [settings(false)]);
    expect((await serveInboundEmail(env(), email())).status).toBe(404);
  });

  test("from an unverified address is refused", async () => {
    world = await scenario();
    await world.put("users", [userDoc({ emailVerified: false })]);
    await world.put("inboundEmailSettings", [settings(true)]);
    expect((await serveInboundEmail(env(), email())).status).toBe(404);
  });

  test("that isn't a message is refused as invalid", async () => {
    expect(await serveInboundEmail(env(), { v: 2 })).toEqual({
      status: 400,
      body: { error: "invalid_payload" },
    });
  });

  test("creates nothing where teak-api takes no writes", async () => {
    const off = env({ TEAK_API_SERVES_WRITES: undefined });
    expect(await serveInboundEmail(off, email())).toEqual({
      status: 501,
      body: { error: "not_served" },
    });
    expect(
      await serveInboundAttachment(off, {
        v: 1,
        receiptKey: `${TEAK_USER}:k`,
        index: 0,
        fileKey: "k",
      })
    ).toEqual({ status: 501, body: { error: "not_served" } });
    expect(documents(world, vault.cards)).toEqual([]);
    expect(documents(world, vault.inboundEmailReceipts)).toEqual([]);
  });

  test("an attachment no receipt holds is unknown", async () => {
    expect(
      await serveInboundAttachment(env(), {
        v: 1,
        receiptKey: `${TEAK_USER}:nope`,
        index: 0,
        fileKey: "k",
      })
    ).toEqual({ status: 404, body: { error: "unknown_attachment" } });
  });
});

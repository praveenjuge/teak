import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { ObjectWriteBlockedError } from "../storage/writeBlocked";
import { failureText } from "../test/effects";
import {
  fakeBackend,
  fakeDeps,
  fixture,
  messageOf,
  testEnv,
} from "../test/emailSupport";
import {
  emailDelivery,
  REJECT_CANT_SAVE,
  REJECT_TOO_BIG,
  REJECT_UNKNOWN_ADDRESS,
} from "./index";

const noNetwork = () =>
  fakeDeps(() => {
    throw new Error("no_bucket");
  });

const withUpload = () =>
  fakeBackend({
    ingest: () => ({
      status: 200,
      body: {
        receiptKey: "receipt_1",
        status: "saved",
        uploads: [{ fileKey: "users/u/cards/c/file/a.pdf", index: 0 }],
      },
    }),
  });

describe("handleEmail: who can send", () => {
  it.live(
    "any address but save@ on the domain is refused before anything is read",
    () =>
      Effect.gen(function* () {
        const { message, rejections } = messageOf(fixture("plain.eml"), {
          to: "notes@in.teakvault.com",
        });
        const teakApi = fakeBackend();
        yield* emailDelivery(
          message,
          testEnv(teakApi.inbound),
          noNetwork().deps
        );
        expect(rejections).toEqual([REJECT_UNKNOWN_ADDRESS]);
        expect(teakApi.ingested).toEqual([]);
      })
  );

  test.each([
    ["an auto-reply", fixture("auto-reply.eml"), "ada.example@gmail.com"],
    ["a bounce", fixture("plain.eml"), ""],
  ])(
    "%s is accepted and dropped, with no request and no reply",
    (_name, eml, from) =>
      runTest(
        Effect.gen(function* () {
          const { message, rejections } = messageOf(eml, { from });
          const teakApi = fakeBackend();
          const net = noNetwork();
          yield* emailDelivery(message, testEnv(teakApi.inbound), net.deps);
          expect(rejections).toEqual([]);
          expect(teakApi.ingested).toEqual([]);
          expect(net.logs).toEqual([
            { event: "inbound_email", outcome: "skipped", reason: "automated" },
          ]);
        })
      )
  );

  it.live("a message over Email Routing's 25 MiB is refused", () =>
    Effect.gen(function* () {
      const { message, rejections } = messageOf(fixture("plain.eml"));
      const big = { ...message, rawSize: 25 * 1024 * 1024 + 1 };
      yield* emailDelivery(big, testEnv(), noNetwork().deps);
      expect(rejections).toEqual([REJECT_TOO_BIG]);
    })
  );

  test.each(["dmarc-fail.eml", "forged-below.eml"])(
    "%s is refused without asking the backend",
    (name) =>
      runTest(
        Effect.gen(function* () {
          const { message, rejections } = messageOf(fixture(name));
          const teakApi = fakeBackend();
          const net = noNetwork();
          yield* emailDelivery(message, testEnv(teakApi.inbound), net.deps);
          expect(rejections).toEqual([REJECT_CANT_SAVE]);
          expect(teakApi.ingested).toEqual([]);
          expect(net.logs[0]).toMatchObject({ outcome: "rejected" });
        })
      )
  );
});

describe("handleEmail: the message the backend gets", () => {
  it.live("hands over the verified sender and the message", () =>
    Effect.gen(function* () {
      const { message, rejections } = messageOf(fixture("multipart.eml"));
      const teakApi = fakeBackend();
      yield* emailDelivery(message, testEnv(teakApi.inbound), noNetwork().deps);

      expect(rejections).toEqual([]);
      expect(teakApi.ingested).toEqual([
        {
          attachments: [],
          // postal-mime gives the Date header as ISO 8601.
          date: "2026-10-14T09:30:00.000Z",
          from: "ada.example@gmail.com",
          // The line break before a multipart boundary belongs to the boundary
          // (RFC 2046), so a part's body ends without it.
          html: "<p>HTML digest text.</p>",
          messageId: expect.stringContaining("@mail.gmail.com>"),
          subject: "Fwd: Weekly digest",
          text: "Plain digest text.",
          v: 1,
        },
      ]);
    })
  );

  it.live(
    "logs carry outcomes and counts, never the sender, subject or body",
    () =>
      Effect.gen(function* () {
        const { message } = messageOf(fixture("plain.eml"));
        const net = noNetwork();
        yield* emailDelivery(message, testEnv(), net.deps);
        expect(net.logs).toEqual([
          {
            attachments: 0,
            event: "inbound_email",
            outcome: "saved",
            uploads: 0,
          },
        ]);
      })
  );

  it.live("an unknown sender is refused", () =>
    Effect.gen(function* () {
      const { message, rejections } = messageOf(fixture("plain.eml"));
      const teakApi = fakeBackend({
        ingest: () => ({ status: 404, body: { error: "unknown_sender" } }),
      });
      yield* emailDelivery(message, testEnv(teakApi.inbound), noNetwork().deps);
      expect(rejections).toEqual([REJECT_CANT_SAVE]);
    })
  );

  it.live("a backend that takes no writes makes the sender retry", () =>
    Effect.gen(function* () {
      const { message } = messageOf(fixture("plain.eml"));
      const teakApi = fakeBackend({
        ingest: () => ({ status: 501, body: { error: "not_served" } }),
      });
      expect(
        yield* failureText(
          emailDelivery(message, testEnv(teakApi.inbound), noNetwork().deps)
        )
      ).toContain("inbound_status_501");
      expect(teakApi.ingested).toHaveLength(3);
    })
  );

  it.live("a deployment without the backend makes the sender retry", () =>
    Effect.gen(function* () {
      const { message } = messageOf(fixture("plain.eml"));
      expect(
        yield* failureText(
          emailDelivery(
            message,
            { INBOUND_EMAIL_DOMAIN: "in.teakvault.com" },
            noNetwork().deps
          )
        )
      ).toContain("email_worker_not_configured");
    })
  );
});

describe("handleEmail: attachments", () => {
  it.live(
    "stores each attachment at the key the backend planned, then finalizes it",
    () =>
      Effect.gen(function* () {
        const { message } = messageOf(fixture("attachments.eml"));
        const teakApi = withUpload();
        const net = fakeDeps();
        yield* emailDelivery(message, testEnv(teakApi.inbound), net.deps);
        expect(net.puts.map((put) => put.key)).toEqual([
          "users/u/cards/c/file/a.pdf",
        ]);
        expect(net.puts[0]?.body.byteLength).toBeGreaterThan(0);
        expect(teakApi.finalized).toMatchObject([
          {
            fileKey: "users/u/cards/c/file/a.pdf",
            index: 0,
            receiptKey: "receipt_1",
            v: 1,
          },
        ]);
      })
  );

  it.live(
    "an account being deleted refuses the write, so nothing is finalized or retried",
    () =>
      Effect.gen(function* () {
        const { message } = messageOf(fixture("attachments.eml"));
        const teakApi = withUpload();
        const net = fakeDeps(() => {
          throw new ObjectWriteBlockedError();
        });
        yield* emailDelivery(message, testEnv(teakApi.inbound), net.deps);
        expect(net.puts).toHaveLength(1);
        expect(teakApi.finalized).toEqual([]);
      })
  );

  it.live("a failing write is retried, then makes the sender try again", () =>
    Effect.gen(function* () {
      const { message } = messageOf(fixture("attachments.eml"));
      const teakApi = withUpload();
      const net = fakeDeps(() => {
        throw new Error("r2_unavailable");
      });
      expect(
        yield* failureText(
          emailDelivery(message, testEnv(teakApi.inbound), net.deps)
        )
      ).toContain("attachments_incomplete");
      expect(net.puts).toHaveLength(3);
      expect(teakApi.finalized).toEqual([]);
    })
  );
});

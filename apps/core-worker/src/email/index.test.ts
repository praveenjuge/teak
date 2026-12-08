import { describe, expect, test } from "bun:test";
import { ObjectWriteBlockedError } from "../storage/writeBlocked";
import {
  fakeBackend,
  fakeDeps,
  fixture,
  messageOf,
  testEnv,
} from "../test/emailSupport";
import {
  handleEmail,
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
  test("any address but save@ on the domain is refused before anything is read", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"), {
      to: "notes@in.teakvault.com",
    });
    const teakApi = fakeBackend();
    await handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps);
    expect(rejections).toEqual([REJECT_UNKNOWN_ADDRESS]);
    expect(teakApi.ingested).toEqual([]);
  });

  test.each([
    ["an auto-reply", fixture("auto-reply.eml"), "ada.example@gmail.com"],
    ["a bounce", fixture("plain.eml"), ""],
  ])(
    "%s is accepted and dropped, with no request and no reply",
    async (_name, eml, from) => {
      const { message, rejections } = messageOf(eml, { from });
      const teakApi = fakeBackend();
      const net = noNetwork();
      await handleEmail(message, testEnv(teakApi.inbound), net.deps);
      expect(rejections).toEqual([]);
      expect(teakApi.ingested).toEqual([]);
      expect(net.logs).toEqual([
        { event: "inbound_email", outcome: "skipped", reason: "automated" },
      ]);
    }
  );

  test("a message over Email Routing's 25 MiB is refused", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"));
    const big = { ...message, rawSize: 25 * 1024 * 1024 + 1 };
    await handleEmail(big, testEnv(), noNetwork().deps);
    expect(rejections).toEqual([REJECT_TOO_BIG]);
  });

  test.each(["dmarc-fail.eml", "forged-below.eml"])(
    "%s is refused without asking the backend",
    async (name) => {
      const { message, rejections } = messageOf(fixture(name));
      const teakApi = fakeBackend();
      const net = noNetwork();
      await handleEmail(message, testEnv(teakApi.inbound), net.deps);
      expect(rejections).toEqual([REJECT_CANT_SAVE]);
      expect(teakApi.ingested).toEqual([]);
      expect(net.logs[0]).toMatchObject({ outcome: "rejected" });
    }
  );
});

describe("handleEmail: the message the backend gets", () => {
  test("hands over the verified sender and the message", async () => {
    const { message, rejections } = messageOf(fixture("multipart.eml"));
    const teakApi = fakeBackend();
    await handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps);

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
  });

  test("logs carry outcomes and counts, never the sender, subject or body", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const net = noNetwork();
    await handleEmail(message, testEnv(), net.deps);
    expect(net.logs).toEqual([
      { attachments: 0, event: "inbound_email", outcome: "saved", uploads: 0 },
    ]);
  });

  test("an unknown sender is refused", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"));
    const teakApi = fakeBackend({
      ingest: () => ({ status: 404, body: { error: "unknown_sender" } }),
    });
    await handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps);
    expect(rejections).toEqual([REJECT_CANT_SAVE]);
  });

  test("a backend that takes no writes makes the sender retry", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const teakApi = fakeBackend({
      ingest: () => ({ status: 501, body: { error: "not_served" } }),
    });
    await expect(
      handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps)
    ).rejects.toThrow("inbound_status_501");
    expect(teakApi.ingested).toHaveLength(3);
  });

  test("a deployment without the backend makes the sender retry", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    await expect(
      handleEmail(
        message,
        { INBOUND_EMAIL_DOMAIN: "in.teakvault.com" },
        noNetwork().deps
      )
    ).rejects.toThrow("email_worker_not_configured");
  });
});

describe("handleEmail: attachments", () => {
  test("stores each attachment at the key the backend planned, then finalizes it", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const teakApi = withUpload();
    const net = fakeDeps();
    await handleEmail(message, testEnv(teakApi.inbound), net.deps);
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
  });

  test("an account being deleted refuses the write, so nothing is finalized or retried", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const teakApi = withUpload();
    const net = fakeDeps(() => {
      throw new ObjectWriteBlockedError();
    });
    await handleEmail(message, testEnv(teakApi.inbound), net.deps);
    expect(net.puts).toHaveLength(1);
    expect(teakApi.finalized).toEqual([]);
  });

  test("a failing write is retried, then makes the sender try again", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const teakApi = withUpload();
    const net = fakeDeps(() => {
      throw new Error("r2_unavailable");
    });
    await expect(
      handleEmail(message, testEnv(teakApi.inbound), net.deps)
    ).rejects.toThrow("attachments_incomplete");
    expect(net.puts).toHaveLength(3);
    expect(teakApi.finalized).toEqual([]);
  });
});

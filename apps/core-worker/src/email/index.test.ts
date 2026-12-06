import { describe, expect, test } from "bun:test";
import {
  fakeDeps,
  fakeTeakApi,
  fixture,
  json,
  messageOf,
  testEnv,
} from "../test/emailSupport";
import {
  handleEmail,
  REJECT_CANT_SAVE,
  REJECT_TOO_BIG,
  REJECT_UNKNOWN_ADDRESS,
} from "./index";

const noNetwork = () => fakeDeps(() => json(500, {}));

const withUpload = (uploadUrl: string) =>
  fakeTeakApi({
    ingest: () => ({
      status: 200,
      body: {
        receiptKey: "receipt_1",
        status: "saved",
        uploads: [{ fileKey: "k", index: 0, uploadUrl }],
      },
    }),
  });

describe("handleEmail: who can send", () => {
  test("any address but save@ on the domain is refused before anything is read", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"), {
      to: "notes@in.teakvault.com",
    });
    const teakApi = fakeTeakApi();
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
      const teakApi = fakeTeakApi();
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
      const teakApi = fakeTeakApi();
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
    const teakApi = fakeTeakApi();
    await handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps);

    expect(rejections).toEqual([]);
    expect(teakApi.ingested).toEqual([
      {
        attachments: [],
        // postal-mime gives the Date header as ISO 8601.
        date: "2026-10-14T09:30:00.000Z",
        from: "ada.example@gmail.com",
        html: "<p>HTML digest text.</p>\n",
        messageId: expect.stringContaining("@mail.gmail.com>"),
        subject: "Fwd: Weekly digest",
        text: "Plain digest text.\n",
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
    const teakApi = fakeTeakApi({
      ingest: () => ({ status: 404, body: { error: "unknown_sender" } }),
    });
    await handleEmail(message, testEnv(teakApi.inbound), noNetwork().deps);
    expect(rejections).toEqual([REJECT_CANT_SAVE]);
  });

  test("a backend that takes no writes makes the sender retry", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const teakApi = fakeTeakApi({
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
  test("plain http is followed only to this machine (the local stack)", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const teakApi = withUpload("http://127.0.0.1:4102/up");
    const net = fakeDeps(() => new Response(null, { status: 200 }));
    await handleEmail(message, testEnv(teakApi.inbound), net.deps);
    expect(net.requests.map((request) => request.method)).toEqual(["PUT"]);
    expect(teakApi.finalized).toMatchObject([
      { fileKey: "k", index: 0, receiptKey: "receipt_1", v: 1 },
    ]);
  });

  test("an upload URL that isn't https is ignored", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const teakApi = withUpload("http://169.254.169.254/x");
    const net = fakeDeps(() => new Response(null, { status: 200 }));
    await handleEmail(message, testEnv(teakApi.inbound), net.deps);
    expect(net.requests).toEqual([]);
    expect(teakApi.finalized).toEqual([]);
  });
});

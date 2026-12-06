import { describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import {
  fakeDeps,
  fixture,
  json,
  messageOf,
  type RecordedRequest,
  TEST_ENV,
} from "../test/emailSupport";
import {
  handleEmail,
  REJECT_CANT_SAVE,
  REJECT_TOO_BIG,
  REJECT_UNKNOWN_ADDRESS,
} from "./index";

const INGEST_URL = "https://test-deployment.convex.site/inbound/email";
const saved = () =>
  json(200, { receiptKey: null, status: "saved", uploads: [] });

describe("handleEmail: who can send", () => {
  test("any address but save@ on the domain is refused before anything is read", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"), {
      to: "notes@in.teakvault.com",
    });
    const net = fakeDeps(saved);
    await handleEmail(message, TEST_ENV, net.deps);
    expect(rejections).toEqual([REJECT_UNKNOWN_ADDRESS]);
    expect(net.requests).toEqual([]);
  });

  test.each([
    ["an auto-reply", fixture("auto-reply.eml"), "ada.example@gmail.com"],
    ["a bounce", fixture("plain.eml"), ""],
  ])(
    "%s is accepted and dropped, with no request and no reply",
    async (_name, eml, from) => {
      const { message, rejections } = messageOf(eml, { from });
      const net = fakeDeps(saved);
      await handleEmail(message, TEST_ENV, net.deps);
      expect(rejections).toEqual([]);
      expect(net.requests).toEqual([]);
      expect(net.logs).toEqual([
        { event: "inbound_email", outcome: "skipped", reason: "automated" },
      ]);
    }
  );

  test("a message over Email Routing's 25 MiB is refused", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"));
    const big = { ...message, rawSize: 25 * 1024 * 1024 + 1 };
    await handleEmail(big, TEST_ENV, fakeDeps(saved).deps);
    expect(rejections).toEqual([REJECT_TOO_BIG]);
  });

  test.each(["dmarc-fail.eml", "forged-below.eml"])(
    "%s is refused without asking Convex",
    async (name) => {
      const { message, rejections } = messageOf(fixture(name));
      const net = fakeDeps(saved);
      await handleEmail(message, TEST_ENV, net.deps);
      expect(rejections).toEqual([REJECT_CANT_SAVE]);
      expect(net.requests).toEqual([]);
      expect(net.logs[0]).toMatchObject({ outcome: "rejected" });
    }
  );
});

describe("handleEmail: the request to Convex", () => {
  test("posts the verified sender and the message, signed over the exact body", async () => {
    const { message, rejections } = messageOf(fixture("multipart.eml"));
    let raw = "";
    const net = fakeDeps(saved);
    const deps = {
      ...net.deps,
      fetch: (input: string, init?: RequestInit) => {
        raw = String(init?.body);
        return net.deps.fetch(input, init);
      },
    };
    await handleEmail(message, TEST_ENV, deps);

    expect(rejections).toEqual([]);
    const [request] = net.requests as [RecordedRequest];
    expect(request.method).toBe("POST");
    expect(request.body).toEqual({
      attachments: [],
      // postal-mime gives the Date header as ISO 8601.
      date: "2026-10-14T09:30:00.000Z",
      from: "ada.example@gmail.com",
      html: "<p>HTML digest text.</p>\n",
      messageId: expect.stringContaining("@mail.gmail.com>"),
      subject: "Fwd: Weekly digest",
      text: "Plain digest text.\n",
      v: 1,
    });
    const timestamp = request.headers.get("x-teak-timestamp");
    expect(timestamp).toBe(String(Date.UTC(2026, 9, 14, 9, 30) / 1000));
    const bodyHash = createHash("sha256").update(raw).digest("hex");
    expect(request.headers.get("x-teak-signature")).toBe(
      createHmac("sha256", "test-inbound-secret")
        .update(
          `teak-inbound-email\nv1\n/inbound/email\n${timestamp}\n${bodyHash}`
        )
        .digest("hex")
    );
  });

  test("logs carry outcomes and counts, never the sender, subject or body", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const net = fakeDeps(saved);
    await handleEmail(message, TEST_ENV, net.deps);
    expect(net.logs).toEqual([
      { attachments: 0, event: "inbound_email", outcome: "saved", uploads: 0 },
    ]);
  });
});

describe("handleEmail: attachments", () => {
  test("plain http is followed only to this machine (the local stack)", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const net = fakeDeps((request) =>
      request.url === INGEST_URL
        ? json(200, {
            receiptKey: "receipt_1",
            status: "saved",
            uploads: [
              { fileKey: "k", index: 0, uploadUrl: "http://127.0.0.1:4102/up" },
            ],
          })
        : json(200, { status: "saved" })
    );
    await handleEmail(message, TEST_ENV, net.deps);
    expect(net.requests.map((request) => request.method)).toContain("PUT");
  });

  test("an upload URL that isn't https is ignored", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const net = fakeDeps((request) =>
      request.url === INGEST_URL
        ? json(200, {
            receiptKey: "receipt_1",
            status: "saved",
            uploads: [
              { fileKey: "k", index: 0, uploadUrl: "http://169.254.169.254/x" },
            ],
          })
        : new Response(null, { status: 200 })
    );
    await handleEmail(message, TEST_ENV, net.deps);
    expect(net.requests).toHaveLength(1);
  });
});

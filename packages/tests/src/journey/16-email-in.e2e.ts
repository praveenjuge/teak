import { Effect } from "effect";
import { REJECT_CANT_SAVE } from "../../../../apps/core-worker/src/email/index";
import type { InboundMessage } from "../../../../apps/core-worker/src/email/types";
import { effectTest, runSpec } from "../effect/suite";
import { clientFor, createAccount, expectVault, gotoApp } from "../helpers/app";
import { coreWorkerUrl } from "../helpers/env";
import { capturePageErrors } from "../helpers/page-hooks";
import { expect } from "../helpers/test";

const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
).toString("base64");

const message = (from: string, marker: string, dmarc = "pass") => {
  const domain = from.split("@")[1];
  const raw = [
    `ARC-Authentication-Results: i=1; mx.cloudflare.net; dkim=pass header.d=${domain} header.s=s1 header.b=AbC; dmarc=${dmarc} header.from=${domain} policy.dmarc=none; spf=pass smtp.mailfrom=${from}; arc=none`,
    `From: Ada Example <${from}>`,
    "To: save@in.teakvault.com",
    `Subject: Fwd: ${marker} notes from the trip`,
    "Date: Tue, 14 Oct 2026 09:30:00 +0000",
    `Message-ID: <${marker}-${dmarc}@mail.example.org>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    `The ${marker} itinerary is attached. We leave at eight and walk the ridge before lunch.`,
    "--b",
    'Content-Type: application/pdf; name="itinerary.pdf"',
    'Content-Disposition: attachment; filename="itinerary.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    PDF,
    "--b--",
    "",
  ].join("\r\n");
  const rejections: string[] = [];
  const inbound: InboundMessage = {
    from,
    headers: new Headers({ from }),
    raw,
    rawSize: raw.length,
    setReject: (reason) => {
      rejections.push(reason);
    },
    to: "save@in.teakvault.com",
  };
  return { inbound, rejections };
};

/**
 * Hands a message to the local Core Worker's email handler (wrangler's local
 * email route), which hands it to the backend in the same Worker, as Email
 * Routing reaches it deployed.
 */
const deliver = Effect.fnUntraced(function* (inbound: InboundMessage) {
  const url = new URL("/cdn-cgi/local/email", coreWorkerUrl());
  url.searchParams.set("from", inbound.from);
  url.searchParams.set("to", inbound.to);
  const response = yield* Effect.promise(() =>
    fetch(url, {
      body: inbound.raw as string,
      method: "POST",
    })
  );
  const answer = yield* Effect.promise(() => response.text());
  const rejected = /rejected email with the following reason: (.*)$/u.exec(
    answer
  );
  if (rejected?.[1]) {
    inbound.setReject(rejected[1]);
  } else if (!response.ok) {
    return yield* Effect.die(
      new Error(`email handler failed: ${response.status} ${answer}`)
    );
  }
});

effectTest(
  "save by email: turn it on, then mail and its attachment become cards",
  {
    timeout: 300_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const account = yield* createAccount({ browser, screen }, "email");
      const api = clientFor(account.apiKey ?? "");
      const marker = `mail${Date.now().toString(36)}`;

      const early = message(account.email, `${marker}early`);
      yield* deliver(early.inbound);
      expect(early.rejections).toEqual([REJECT_CANT_SAVE]);

      yield* gotoApp(browser, "/settings/integrations");
      yield* Effect.promise(() =>
        screen
          .getByRole("region", "Save by email")
          .getByRole("switch", "Save by email")
          .click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("save@in.teakvault.com")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText(`Send from ${account.email}`, { exact: false })
        ).toBeVisible()
      );

      const spoofed = message(account.email, `${marker}spoof`, "fail");
      yield* deliver(spoofed.inbound);
      expect(spoofed.rejections).toEqual([REJECT_CANT_SAVE]);

      const sent = message(account.email, marker);
      yield* deliver(sent.inbound);
      expect(sent.rejections).toEqual([]);

      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.promise(() => api.cards.list({ tag: "email" })).pipe(
                  Effect.map((value) =>
                    value.items.map((card) => card.type).sort()
                  )
                )
              ),
            { timeout: 60_000 }
          )
          .toEqual(["document", "text"])
      );

      yield* deliver(message(account.email, marker).inbound);
      expect(
        (yield* Effect.promise(() => api.cards.list({ tag: "email" }))).items
      ).toHaveLength(2);

      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() =>
        expect(
          screen.getByText(`${marker} notes from the trip`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("itinerary.pdf", { exact: false })).toBeVisible(
          { timeout: 30_000 }
        )
      );

      // The server renders Settings from its own clock, and a browser's clock
      // can read later. The page still hydrates without a mismatch, then says
      // when the last email came by the browser's clock.
      const pageErrors = yield* capturePageErrors(browser);
      yield* Effect.promise(() =>
        browser.addInitScript(() => {
          const realNow = Date.now.bind(Date);
          Date.now = () => realNow() + 5 * 60_000;
        })
      );
      yield* gotoApp(browser, "/settings/integrations");
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              browser.evaluate(
                () =>
                  /Last email received (\d+) minutes ago/u.exec(
                    document.body.innerText
                  )?.[1] ?? null
              ),
            { timeout: 30_000 }
          )
          .toMatch(/^\d+$/u)
      );
      expect(
        pageErrors.errors.filter((error) => /#418|hydrat/iu.test(error))
      ).toEqual([]);
    })
);

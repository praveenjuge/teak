import { test } from "bun:test";
import { Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { english } from "@/__tests__/helpers/scene";
import { I18n } from "@/lib/i18n";
import { EmailSaving, EmailSection, SetEmailSaving } from "../EmailSection";

const off = {
  address: "save@in.teakvault.com",
  enabled: false,
  lastReceivedAt: null,
  sender: "ada@example.com",
  senderVerified: true,
};
const toggle = HtmlLocator.role("switch", { name: "Save by email" });

type Scene = Effect.Success<ReturnType<typeof make>>;
const make = (state: typeof off) =>
  Effect.map(HtmlScene.make(EmailSection, {}), (s) =>
    s.shared(I18n, english).shared(EmailSaving, AsyncResult.success(state))
  );
/** The section showing `state`; every command it starts must be named. */
const scene = (state: typeof off, steps: (s: Scene) => unknown) =>
  make(state).pipe(Effect.map(steps), Effect.scoped, Effect.runSync);

test("turning Save by email on asks once, and holds the switch until it's answered", () => {
  scene(off, (s) =>
    s
      .expect(toggle)
      .toBeChecked(false)
      .click(toggle)
      .expectExact(SetEmailSaving.make({ enabled: true }))
      .expect(toggle)
      .toBeDisabled()
      .resolve(SetEmailSaving, EmailSection.message.Changed())
      .expect(toggle)
      .toBeDisabled(false)
  );
});

test("a refused change says why and gives the switch back", () => {
  const { message } = EmailSection;
  scene(off, (s) =>
    s
      .click(toggle)
      .resolve(SetEmailSaving, message.FailedChange({ reason: "rateLimited" }))
      .expect(HtmlLocator.role("alert"))
      .toHaveText(english.t("settings.inboundEmail")("rateLimited"))
      .expect(toggle)
      .toBeDisabled(false)
      .click(toggle)
      .expect(HtmlLocator.role("alert"))
      .toBeAbsent()
      .expectExact(SetEmailSaving.make({ enabled: true }))
      .resolve(SetEmailSaving, message.Changed())
  );
});

test("an unverified sender can't turn it on", () => {
  scene({ ...off, senderVerified: false }, (s) =>
    s.expect(toggle).toBeDisabled()
  );
});

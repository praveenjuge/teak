import { afterEach, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { createAppTransport } from "@/__tests__/helpers/appTransport";
import { servicesOf } from "@/__tests__/helpers/page";

const transport = await createAppTransport();
const { accountQueries } = await import("@/lib/queries/account");
const { EmailSection } = await import("../EmailSection");
afterEach(transport.reset);

const toggle = HtmlLocator.role("switch");

it.live(
  "two quick presses send one change, and the switch waits for its answer",
  () =>
    Effect.gen(function* () {
      transport.client.setQueryData(accountQueries.emailSaving().queryKey, {
        address: "save@in.teakvault.com",
        enabled: false,
        lastReceivedAt: null,
        sender: "ada@example.com",
        senderVerified: true,
      });
      let answer: (value: unknown) => void = () => undefined;
      transport.onCall(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          })
      );
      const settled = TestHost.settle.pipe(
        Effect.andThen(transport.settle()),
        Effect.andThen(TestHost.settle)
      );
      const program = Effect.gen(function* () {
        const root = yield* TestHost.mount(EmailSection, {});
        yield* settled;
        const before = root.get(toggle);
        Locator.fire(before, "click");
        Locator.fire(before, "click");
        yield* settled;
        expect(transport.calls).toEqual([
          {
            args: { body: { enabled: true } },
            kind: "mutation",
            path: "setEmailSaving",
          },
        ]);
        expect(root.get(toggle).attrs).toHaveProperty("disabled");
        answer(null);
        yield* settled;
        expect(root.get(toggle).attrs).not.toHaveProperty("disabled");
      });
      yield* program.pipe(
        Effect.scoped,
        Effect.provide(TestHost.layer()),
        Effect.provideContext(servicesOf(transport.client))
      );
    })
);

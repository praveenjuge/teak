import { CHECKOUT_DONE_PARAM } from "@teak/shared/polarPlans";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Effect, Schedule, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom, readAgain, type StoreService } from "@/lib/appStore/ui";
import { currentTranslations } from "@/lib/i18n";
import { accountQueries } from "@/lib/queries/account";
import { locationAtom, routerAtom } from "@/lib/routerAtom";
import { toast } from "../ui/toast";

const POLL_MS = 2000;
export const GIVE_UP_MS = 120_000;

const accountAtom = queryAtom(accountQueries.me());
const billingAtom = queryAtom(accountQueries.billing());
const returnedAtom = Atom.map(
  locationAtom,
  ({ search }) => search[CHECKOUT_DONE_PARAM] === "success"
);

/** Whether Polar just sent them back from a checkout they paid. */
export const BackFromCheckout = UiAtom.share(returnedAtom, {
  name: "BackFromCheckout",
});

const untilPro = Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
  AtomRegistry.toStream(registry, accountAtom).pipe(
    Stream.filter((account) => dataOf(account)?.plan === "pro"),
    Stream.take(1),
    Stream.runDrain
  )
);

const welcome = Effect.map(currentTranslations, (words) => {
  toast.success(words().t("app.settings")("welcomePro"));
});

/** Goes to a page of Settings in place of this one. */
const replaceWith = (to: string) =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
    Effect.sync(() => {
      registry.get(routerAtom)?.navigate({ replace: true, to });
    })
  );

/** Welcomes them once this tab sees the plan they pay for in another. */
export class WelcomeToPro extends Command.Service<WelcomeToPro>()(
  "settings/WelcomeToPro",
  { mode: "switch" }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) => () =>
        untilPro.pipe(Effect.andThen(welcome), Effect.provideContext(context))
    )
  );
}

// Polar sends people back to Settings > Plan with `?checkout=success`, often
// before its webhook has made the account Pro. Until Pro shows, Plan says the
// upgrade is finishing and this reads the account again; then it welcomes
// them and drops the param.
const finishUpgrade = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  yield* AtomRegistry.toStream(registry, returnedAtom).pipe(
    Stream.filter((returned) => returned),
    Stream.runForEach(() =>
      Effect.gen(function* () {
        yield* untilPro.pipe(
          Effect.raceFirst(
            readAgain(accountQueries.me()).pipe(
              Effect.delay(POLL_MS),
              Effect.repeat(Schedule.forever)
            )
          ),
          Effect.andThen(welcome),
          Effect.timeoutOrElse({
            duration: GIVE_UP_MS,
            orElse: () =>
              Effect.map(currentTranslations, (words) => {
                toast.info(words().t("app.settings")("upgradeSlow"));
              }),
          })
        );
        yield* replaceWith(SETTINGS_PATHS.plan);
      })
    )
  );
});

const running = (
  effect: Effect.Effect<void, never, AtomRegistry.AtomRegistry | StoreService>
) => Stream.drain(Stream.fromEffect(effect));

export const checkoutReturn = Subscription.make(
  "checkout-return",
  running(finishUpgrade)
);

/** Plan has nothing to show where plans aren't sold. */
export const leaveUnsoldPlan = Subscription.make(
  "unsold-plan",
  running(
    Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
      AtomRegistry.toStream(registry, billingAtom).pipe(
        Stream.filter((billing) => dataOf(billing)?.enabled === false),
        Stream.take(1),
        Stream.runForEach(() => replaceWith(SETTINGS_PATHS.account))
      )
    )
  )
);

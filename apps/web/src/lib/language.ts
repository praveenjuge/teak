import {
  createTeakTranslator,
  isSupportedLocale,
  loadMessages,
  SUPPORTED_LOCALES,
  type UiLocale,
  withEnglishFallback,
} from "@teak/i18n";
import { captureEvent } from "@teak/shared/analytics";
import { Data, Effect, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as UiAtom from "effect/ui/UiAtom";
import { toast } from "@/components/ui/toast";
import { TOAST_IDS, UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { v1Mutation } from "./appQueries";
import { detached, writer } from "./appStore/ui";
import { currentTranslations } from "./i18n";
import { writeLocaleCookie } from "./locale";
import { localeAtom } from "./localeAtom";
import { setPostHogPersonProperties } from "./posthog-client";
import { routerAtom } from "./routerAtom";
import { fire } from "./scoped";

const changingAtom = Atom.make(false).pipe(Atom.keepAlive);

/** Whether the account's language is being changed. */
export const LanguageChanging = UiAtom.share(changingAtom, {
  name: "LanguageChanging",
});

class MessagesUnavailable extends Data.TaggedError("MessagesUnavailable")<{
  readonly cause: unknown;
}> {}

const messagesOf = (locale: UiLocale) =>
  Effect.tryPromise({
    try: () => loadMessages(locale),
    catch: (cause) => new MessagesUnavailable({ cause }),
  });

// Undo dismisses its own notification, so each change gets a fresh id;
// reusing the dismissed one would hide the confirmation.
let changes = 0;
const toastId = (change: number) => `${TOAST_IDS.language}-${change}`;

/** Changes the language here and on the account, and offers to undo it. */
export class ChangeLanguage extends Command.Service<ChangeLanguage>()(
  "@teak/web/ChangeLanguage",
  { args: { to: Schema.Literals(SUPPORTED_LOCALES) } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const words = yield* currentTranslations;
      const save = yield* writer(v1Mutation("updateMe"));

      const show = (locale: UiLocale) =>
        Effect.map(messagesOf(locale), (messages) => {
          writeLocaleCookie(locale);
          registry.set(localeAtom, { locale, messages });
          return messages;
        });

      const change = (to: (typeof SUPPORTED_LOCALES)[number]) =>
        Effect.gen(function* () {
          const from = registry.get(localeAtom).locale;
          if (from === to || registry.get(changingAtom)) {
            return;
          }
          registry.set(changingAtom, true);
          const messages = yield* show(to).pipe(
            Effect.tap(() => save({ body: { locale: to } })),
            Effect.catch(() =>
              Effect.gen(function* () {
                yield* Effect.ignore(show(from));
                toast.error(words().t("settings.language")("changeFailed"), {
                  id: TOAST_IDS.language,
                });
                return null;
              })
            ),
            Effect.ensuring(
              Effect.sync(() => registry.set(changingAtom, false))
            )
          );
          if (!messages) {
            return;
          }
          // Page titles come from the loaded routes.
          registry.get(routerAtom)?.invalidate();
          captureEvent("locale_changed", { from, to });
          setPostHogPersonProperties({ locale: to });
          const t = createTeakTranslator(to, withEnglishFallback(messages));
          toast.dismiss(toastId(changes));
          changes += 1;
          toast.success(t("settings.language.changed"), {
            id: toastId(changes),
            duration: UNDO_TOAST_DURATION_MS,
            action: isSupportedLocale(from)
              ? { label: t("common.undo"), onClick: () => fire(change(from)) }
              : undefined,
          });
        });
      return ({ to }) => detached(change(to));
    })
  );
}

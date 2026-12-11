import { PSEUDO_LOCALE } from "@teak/i18n";
import { Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LoaderCircle } from "vadivam";
import { isLocaleChange } from "../../lib/locale";
import { MESSAGE_TYPES } from "../../types/messages";
import { causeMessage, isErrorAnswer, messageOf, User } from "./answers";
import { Extension } from "./Extension";
import { PendingSaves, PrivateSessionNotice } from "./PendingSaves";
import { SignedIn } from "./SignedIn";
import { Button, I18n, Icon, StatusView, translate, Wordmark } from "./view";

// ---------------------------------------------------------------------------
// The popup: who is signed in, and the screen for that.

const Session = UiSchema.TaggedEnum({
  Failed: { message: Schema.NullOr(Schema.String) },
  Loading: {},
  SignedIn: { user: User },
  SignedOut: {
    finishing: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  },
});

export const PopupMessage = UiSchema.TaggedEnum({
  ChangedAccount: {},
  ChangedLocale: {},
  ClickedSignIn: {},
  ClickedTryAgain: {},
  FailedLoadSession: { message: Schema.NullOr(Schema.String) },
  FailedSignIn: { message: Schema.NullOr(Schema.String) },
  LoadedLocale: { i18n: I18n },
  LoadedSession: {
    finishing: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    pendingCount: Schema.Number,
    privateSession: Schema.Boolean,
    user: Schema.NullOr(User),
  },
  StartedSignIn: {},
  ToggledPseudoLocale: { on: Schema.Boolean },
});

const AuthState = Schema.Struct({
  authenticated: Schema.optional(Schema.Boolean),
  message: Schema.optional(Schema.String),
  notice: Schema.optional(Schema.Unknown),
  pending: Schema.optional(Schema.Boolean),
  pendingCount: Schema.optional(Schema.Number),
  privateSession: Schema.optional(Schema.Boolean),
  status: Schema.optional(Schema.String),
  user: Schema.optional(User),
});
const decodeAuthState = Schema.decodeUnknownOption(AuthState);

/** Asks the background who is signed in and how many saves wait. */
export class LoadSession extends Command.Service<LoadSession>()(
  "teak/extension/popup/LoadSession",
  { mode: "switch", success: PopupMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        extension.send({ type: MESSAGE_TYPES.GET_AUTH_STATE }).pipe(
          Effect.match({
            onFailure: ({ cause }) =>
              PopupMessage.FailedLoadSession({ message: causeMessage(cause) }),
            onSuccess: (answer) => {
              const decoded = decodeAuthState(answer);
              if (decoded._tag === "None") {
                return PopupMessage.FailedLoadSession({ message: null });
              }
              const state = decoded.value;
              if (state.status === "error") {
                return PopupMessage.FailedLoadSession({
                  message: state.message || null,
                });
              }
              return PopupMessage.LoadedSession({
                finishing: Boolean(state.pending),
                notice: typeof state.notice === "string" ? state.notice : null,
                pendingCount: state.pendingCount ?? 0,
                privateSession: Boolean(state.privateSession),
                user: state.authenticated && state.user ? state.user : null,
              });
            },
          })
        );
    })
  );
}

export class SignIn extends Command.Service<SignIn>()(
  "teak/extension/popup/SignIn",
  {
    success: PopupMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        extension.send({ type: MESSAGE_TYPES.SIGN_IN }).pipe(
          Effect.match({
            onFailure: () => PopupMessage.FailedSignIn({ message: null }),
            onSuccess: (answer) =>
              isErrorAnswer(answer)
                ? PopupMessage.FailedSignIn({ message: messageOf(answer) })
                : PopupMessage.StartedSignIn(),
          })
        );
    })
  );
}

export class LoadLocale extends Command.Service<LoadLocale>()(
  "teak/extension/popup/LoadLocale",
  { mode: "switch", success: PopupMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        extension.loadLocale.pipe(
          Effect.map((i18n) => PopupMessage.LoadedLocale({ i18n }))
        );
    })
  );
}

export class SetPseudoLocale extends Command.Service<SetPseudoLocale>()(
  "teak/extension/popup/SetPseudoLocale",
  { args: { on: Schema.Boolean } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ on }) => extension.setPseudoLocale(on);
    })
  );
}

const ACCOUNT_KEYS = ["teakOAuthState", "teakPendingSaveChanged"];

export const PopupNoDeps = Html.component({
  message: PopupMessage,
  model: Schema.Struct({
    i18n: I18n,
    pendingCount: Schema.Number,
    privateSession: Schema.Boolean,
    session: Session,
    signInError: Schema.NullOr(Schema.String),
  }),
  name: "Popup",
  props: Schema.Struct({
    /** Draws the pseudo-locale switch, in development builds. */
    dev: Schema.Boolean,
    i18n: I18n,
    uploadWindow: Schema.Boolean,
    uploadsInWindow: Schema.Boolean,
  }),
}).make({
  init: ($) =>
    $.set({
      i18n: $.props.i18n,
      pendingCount: 0,
      privateSession: false,
      session: Session.Loading(),
      signInError: null,
    }).run(LoadSession.make()),
  update: ($, message) => {
    const model = $.model;
    return PopupMessage.match(message, {
      ChangedAccount: () => $.set(model).run(LoadSession.make()),
      ChangedLocale: () => $.set(model).run(LoadLocale.make()),
      ClickedSignIn: () =>
        $.set({ ...model, signInError: null }).run(SignIn.make()),
      ClickedTryAgain: () =>
        $.set({ ...model, session: Session.Loading() }).run(LoadSession.make()),
      FailedLoadSession: ({ message: text }) =>
        $.set({ ...model, session: Session.Failed({ message: text }) }),
      FailedSignIn: ({ message: text }) =>
        $.set({
          ...model,
          signInError:
            text ?? translate(model.i18n, "extension.popup")("signInFailed"),
        }),
      LoadedLocale: ({ i18n }) => $.set({ ...model, i18n }),
      LoadedSession: ({
        finishing,
        notice,
        pendingCount,
        privateSession,
        user,
      }) =>
        $.set({
          ...model,
          pendingCount,
          privateSession,
          session: user
            ? Session.SignedIn({ user })
            : Session.SignedOut({ finishing, notice }),
        }),
      StartedSignIn: () => model,
      ToggledPseudoLocale: ({ on }) =>
        $.set(model).run(SetPseudoLocale.make({ on })),
    });
  },
  subscriptions: () => [
    Subscription.make(
      "storage",
      Stream.unwrap(
        Effect.map(Extension, (extension) => extension.storageChanges)
      ).pipe(
        Stream.map(({ area, changes }) => {
          if (isLocaleChange({ ...changes }, area)) {
            return PopupMessage.ChangedLocale();
          }
          return area === "local" && ACCOUNT_KEYS.some((key) => key in changes)
            ? PopupMessage.ChangedAccount()
            : null;
        }),
        Stream.filter((message) => message !== null)
      )
    ),
  ],
  view: (h, model) => {
    const i18n = model.i18n;
    const t = translate(i18n, "extension.popup");
    const screen = Session.match(model.session, {
      Failed: ({ message: text }) =>
        h.div
          .class("flex min-h-80 flex-col items-center justify-center px-8")
          .children(
            StatusView(h, {
              autoClose: false,
              detail: text || t("loadAccountFailed"),
              title: t("somethingWentWrong"),
              tone: "error",
            }).children(
              Button(h, { size: "sm", variant: "outline" })
                .on("click", PopupMessage.ClickedTryAgain())
                .children(t("tryAgain"))
            )
          ),
      Loading: () =>
        h.div.class("flex min-h-80 items-center justify-center").children(
          Icon(h, LoaderCircle, {
            class: "text-primary size-5 animate-spin",
          }).attrs({
            "aria-hidden": "false",
            "aria-label": t("loading"),
            role: "img",
          })
        ),
      SignedIn: ({ user }) =>
        SignedIn(h, {
          key: user.id,
          props: {
            i18n,
            pendingCount: model.pendingCount,
            privateSession: model.privateSession,
            uploadWindow: h.props.uploadWindow,
            uploadsInWindow: h.props.uploadsInWindow,
            user,
          },
        }),
      SignedOut: ({ finishing, notice }) =>
        h.div
          .class(
            "flex min-h-80 flex-col items-center justify-center gap-6 px-8 py-10 text-center"
          )
          .children(
            Wordmark(h, "h-6 w-auto"),
            h.div
              .class("space-y-1.5")
              .children(
                h.h1
                  .class("text-lg font-semibold tracking-tight")
                  .children(t("headline")),
                h.p
                  .class("text-muted-foreground text-balance")
                  .children(t("signInPrompt"))
              ),
            model.pendingCount > 0
              ? PendingSaves(h, {
                  props: { count: model.pendingCount, i18n },
                })
              : null,
            model.privateSession ? PrivateSessionNotice(h, i18n) : null,
            notice
              ? h.p
                  .attr("role", "status")
                  .class("text-muted-foreground")
                  .children(notice)
              : null,
            model.signInError
              ? h.p
                  .attr("role", "alert")
                  .class("text-destructive")
                  .children(model.signInError)
              : null,
            Button(h, { class: "w-full", size: "lg" })
              .disabled(finishing)
              .on("click", PopupMessage.ClickedSignIn())
              .children(
                ...(finishing
                  ? [
                      Icon(h, LoaderCircle, { class: "animate-spin" }),
                      t("finishingSignIn"),
                    ]
                  : [t("signIn")])
              )
          ),
    });
    return h.div.children(
      screen,
      h.props.dev
        ? h.label
            .class(
              "text-muted-foreground flex items-center justify-center gap-2 border-t border-dashed py-1.5 text-xs"
            )
            .children(
              h.input
                .attr("type", "checkbox")
                .checked(i18n.locale === PSEUDO_LOCALE)
                .on("change", ({ checked }) =>
                  PopupMessage.ToggledPseudoLocale({ on: checked })
                ),
              t("pseudoLocale")
            )
        : null
    );
  },
});

/** The toolbar popup, with what it runs; only `Extension` is left to provide. */
export const Popup = PopupNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadSession.layer,
      SignIn.layer,
      LoadLocale.layer,
      SetPseudoLocale.layer
    )
  )
);

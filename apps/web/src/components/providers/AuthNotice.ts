import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { withApp } from "@/lib/appStore/ui";
import { type AuthGate, authGateAtom, retryAuth } from "@/lib/authGate";
import { appRelativePath, signInPath } from "@/lib/authUrls";
import { I18n, type Translations } from "@/lib/i18n";
import { signingOutAtom, signOutOnce } from "@/lib/signOutOnce";
import { StatusScreen } from "../StatusScreen";

const Gate = UiAtom.share(authGateAtom, { name: "AuthGate" });
const SigningOut = UiAtom.share(signingOutAtom, { name: "SigningOut" });

const BLOCKED_MESSAGE_KEYS = {
  verify_email: "verifyEmail",
  frozen: "frozen",
  quarantined: "quarantined",
} as const;

class Retry extends Command.Service<Retry>()("auth/Retry", {}) {
  static readonly layer = this.toLayer(withApp(() => retryAuth));
}

class SignOut extends Command.Service<SignOut>()("auth/SignOut", {}) {
  static readonly layer = this.toLayer(withApp(() => signOutOnce));
}

/**
 * Signs in again. The server may still hold the session the app rejected, so
 * `renew` asks AuthKit for a fresh one instead of going straight back to the
 * same page.
 */
const SignIn = Command.make(
  "SignInAgain",
  { args: { here: Schema.Boolean } },
  ({ here }) =>
    Effect.sync(() => {
      const { pathname, search } = window.location;
      window.location.replace(
        signInPath({
          renew: true,
          ...(here ? { next: appRelativePath(pathname) + search } : {}),
        })
      );
      return Component.noop;
    })
);

const Message = UiSchema.TaggedEnum({ ClickedAction: {}, ClickedSignOut: {} });

const wordsFor = (gate: AuthGate, i18n: Translations) => {
  const auth = i18n.t("providers.auth");
  const tryAgain = i18n.t("common")("tryAgain");
  switch (gate.state) {
    case "blocked":
      return {
        action: tryAgain,
        message: auth(`blocked.${BLOCKED_MESSAGE_KEYS[gate.why]}`),
      };
    case "sessionChanged":
      return { action: auth("signIn"), message: auth("sessionChanged") };
    case "signInAgain":
      return { action: auth("signIn"), message: auth("signInAgain") };
    default:
      return {
        action: tryAgain,
        message: i18n.t("providers.authUnavailable")("message"),
      };
  }
};

/** Stands in for the vault while this session may not see it. */
export const AuthNotice = Html.component({
  name: "AuthNotice",
  model: Schema.Null,
  message: Message,
  reads: { gate: Gate, i18n: I18n, signingOut: SigningOut },
})
  .make({
    init: () => null,
    update: {
      ClickedAction: ($) => {
        const { state } = $.reads.gate;
        return state === "sessionChanged" || state === "signInAgain"
          ? $.run(SignIn.make({ here: state === "signInAgain" }))
          : $.run(Retry.make());
      },
      ClickedSignOut: ($) => $.run(SignOut.make()),
    },
    view: (h) => {
      const { gate, i18n, signingOut } = h.reads;
      const blocked = gate.state === "blocked";
      return h.div.class("contents").children(
        gate.state !== "open" &&
          gate.state !== "loading" &&
          StatusScreen(h, {
            key: "status",
            onEmit: {
              ClickedAction: () => Message.ClickedAction(),
              ClickedSecondary: () => Message.ClickedSignOut(),
            },
            props: {
              ...wordsFor(gate, i18n),
              role: blocked ? "status" : "alert",
              secondary: blocked
                ? {
                    disabled: signingOut,
                    label: i18n.t("providers.auth")("signOut"),
                  }
                : null,
            },
          })
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(Retry.layer, SignOut.layer)));

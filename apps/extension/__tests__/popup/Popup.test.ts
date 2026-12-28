import { describe, expect, test } from "bun:test";
import { englishMessages } from "@teak/shared/i18n";
import { Story } from "effect/ui/testing";
import {
  LoadSession,
  Popup,
  PopupMessage,
  SignIn,
} from "../../entrypoints/popup/Popup";

const i18n = { locale: "en", messages: englishMessages } as const;
const props = { dev: false, i18n, uploadWindow: false, uploadsInWindow: false };
const session = {
  finishing: false,
  notice: null,
  pendingCount: 0,
  privateSession: false,
  user: null,
};

describe("Popup", () => {
  test("loads the account, then shows the signed-in popup", () => {
    const s = Story.start(Popup, props);
    expect(s.model.session._tag).toBe("Loading");
    s.resolve(
      LoadSession,
      PopupMessage.LoadedSession({
        ...session,
        pendingCount: 3,
        user: { email: "person@example.com", id: "u1" },
      })
    );
    expect(s.model.session._tag).toBe("SignedIn");
    expect(s.model.pendingCount).toBe(3);
  });

  test("signed out, a failed sign-in says so", () => {
    const s = Story.start(Popup, props)
      .resolve(LoadSession, PopupMessage.LoadedSession(session))
      .send(PopupMessage.ClickedSignIn())
      .resolve(SignIn, PopupMessage.FailedSignIn({ message: null }));
    expect(s.model.session._tag).toBe("SignedOut");
    expect(s.model.signInError).toBe(
      englishMessages.extension.popup.signInFailed
    );
  });

  test("an account that can't load offers Try again", () => {
    const s = Story.start(Popup, props).resolve(
      LoadSession,
      PopupMessage.FailedLoadSession({ message: "Offline" })
    );
    expect(s.model.session).toMatchObject({
      _tag: "Failed",
      message: "Offline",
    });
    s.send(PopupMessage.ClickedTryAgain());
    expect(s.model.session._tag).toBe("Loading");
    s.keepPending(LoadSession);
  });

  test("a sign-in or a pending save elsewhere reloads the account", () => {
    const s = Story.start(Popup, props)
      .resolve(LoadSession, PopupMessage.LoadedSession(session))
      .subscription("storage", PopupMessage.ChangedAccount());
    expect(s.pending.map(({ command }) => command.name)).toEqual([
      LoadSession.key,
    ]);
    s.keepPending(LoadSession);
  });
});

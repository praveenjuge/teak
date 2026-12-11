import { isLocalDevelopmentHostname } from "@teak/shared/localHosts";
import {
  Config,
  ConfigProvider,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";

/** Sign-in settings are missing or too weak to use. */
export class SignInNotConfigured extends Schema.TaggedError<SignInNotConfigured>()(
  "SignInNotConfigured",
  { message: Schema.String }
) {}

/** The WorkOS callback URL is malformed or points somewhere unsafe. */
export class InvalidSignInCallback extends Schema.TaggedError<InvalidSignInCallback>()(
  "InvalidSignInCallback",
  { message: Schema.String }
) {}

export interface WorkosWebConfig {
  readonly clientId: string;
  readonly origin: string;
  readonly redirectUri: string;
}

const notConfigured = new SignInNotConfigured({
  message: "Sign-in is not configured for this environment.",
});
const invalidCallback = new InvalidSignInCallback({
  message: "Invalid sign-in callback configuration.",
});

const optional = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value.length > 0))
  );

/** The raw settings, as Effect `Config` (Workers put them on `process.env`). */
const settings = Config.all({
  clientId: optional("WORKOS_CLIENT_ID"),
  cookiePassword: Config.option(Config.Redacted("WORKOS_COOKIE_PASSWORD")),
  nodeEnv: optional("NODE_ENV"),
  redirect: optional("VITE_PUBLIC_WORKOS_REDIRECT_URI"),
});

const CLIENT_ID = /^client_[A-Za-z0-9]+$/;

/**
 * Teak's sign-in settings, checked: a registered client id, a cookie
 * password of at least 32 characters, and a `/callback` URL on https (or
 * plain http on this machine outside production).
 */
export const workosWebConfig: Effect.Effect<
  WorkosWebConfig,
  SignInNotConfigured | InvalidSignInCallback
> = Effect.gen(function* () {
  const { clientId, cookiePassword, nodeEnv, redirect } = yield* settings.pipe(
    Effect.mapError(() => notConfigured)
  );
  const password = Option.map(cookiePassword, Redacted.value).pipe(
    Option.getOrElse(() => "")
  );
  if (
    !(Option.isSome(clientId) && CLIENT_ID.test(clientId.value)) ||
    password.length < 32 ||
    Option.isNone(redirect)
  ) {
    return yield* notConfigured;
  }
  const url = yield* Effect.try({
    try: () => new URL(redirect.value),
    catch: () => invalidCallback,
  });
  const local = isLocalDevelopmentHostname(url.hostname);
  const plainHttpAllowed =
    Option.getOrUndefined(nodeEnv) !== "production" &&
    local &&
    url.protocol === "http:";
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/callback" ||
    (url.protocol !== "https:" && !plainHttpAllowed)
  ) {
    return yield* invalidCallback;
  }
  return {
    clientId: clientId.value,
    origin: url.origin,
    redirectUri: url.toString(),
  };
});

const definedOnly = (environment: NodeJS.ProcessEnv) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );

/**
 * `workosWebConfig` read from `environment`, for code that isn't on
 * Effect: throws an `Error` with the failure's message.
 */
export function readWorkosWebConfig(
  environment: NodeJS.ProcessEnv = process.env
): WorkosWebConfig {
  const result = Effect.runSync(
    workosWebConfig.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: definedOnly(environment) })
      ),
      Effect.result
    )
  );
  if (Result.isFailure(result)) {
    throw new Error(result.failure.message);
  }
  return result.success;
}

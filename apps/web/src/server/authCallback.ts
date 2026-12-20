import {
  CookieSessionStorage,
  createAuthService,
  type HeadersBag,
} from "@workos/authkit-session";
import { Effect } from "effect";
import { Cookies } from "effect/http";
import { authMethodCookie } from "@/lib/auth-method";
import { appReturnPath, signInPath } from "@/lib/authUrls";
import { serializeCookie } from "@/lib/cookie";
import { getSafeNextPath } from "@/lib/safe-next-path";
import { sessionHintCookie } from "@/lib/session-hint";
import { configureWorkos } from "./workos";

class RequestCookies extends CookieSessionStorage<Request, Response> {
  getCookie(request: Request, name: string) {
    return Effect.runPromise(
      Effect.sync(
        () =>
          Cookies.parseHeader(request.headers.get("cookie") ?? "")[name] ?? null
      )
    );
  }
}

const authkit = createAuthService<Request, Response>({
  sessionStorageFactory: (config) => new RequestCookies(config),
});

// AuthKit emits a session and a verifier deletion as distinct Set-Cookie values.
function redirect(location: URL, status: number, headers?: HeadersBag) {
  const response = new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", Location: location.href },
  });
  for (const [name, values] of Object.entries(headers ?? {})) {
    for (const value of Array.isArray(values) ? values : [values]) {
      response.headers.append(name, value);
    }
  }
  return response;
}

export const authCallback = Effect.fn("web.authCallback")(function* (
  request: Request
) {
  const { origin } = configureWorkos();
  const query = new URL(request.url).searchParams;
  const code = query.get("code");
  const state = query.get("state") ?? undefined;
  if (code === null && state === undefined) {
    return redirect(new URL(signInPath(), origin), 302);
  }

  const result = code
    ? yield* Effect.tryPromise(() =>
        authkit.handleCallback(request, new Response(), { code, state })
      ).pipe(Effect.orElseSucceed(() => null))
    : null;
  if (!result) {
    // On failure AuthKit throws before returning any cookie headers.
    const cleared = state
      ? yield* Effect.tryPromise(() =>
          authkit.clearPendingVerifier(undefined, { state })
        ).pipe(Effect.orElseSucceed(() => null))
      : null;
    return redirect(
      new URL(signInPath({ reauth: true }), origin),
      302,
      cleared?.headers
    );
  }

  const target = new URL(
    getSafeNextPath(result.returnPathname) ?? appReturnPath(null),
    origin
  );
  const response = redirect(target, 307, result.headers);
  response.headers.append(
    "Set-Cookie",
    serializeCookie(sessionHintCookie(origin, true))
  );
  const method = result.authResponse.authenticationMethod;
  if (method) {
    response.headers.append(
      "Set-Cookie",
      serializeCookie(authMethodCookie(method, target.protocol === "https:"))
    );
  }
  return response;
});

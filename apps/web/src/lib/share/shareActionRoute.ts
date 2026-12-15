import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import {
  SHARE_FILES_FIELD,
  SHARE_FILES_MISSING,
  SHARE_TEXT_FIELDS,
  type SharedText,
  shareLibraryPath,
} from "./sharedContent";

/**
 * The system share sheet posts here. The service worker normally answers
 * first; this runs when it didn't (it never installed, or the browser removed
 * it). The text still reaches the composer, but files can't follow a redirect,
 * so the library says they were lost.
 */
export function handleShareAction(request: Request): Promise<Response> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const form = yield* Effect.tryPromise(() => request.formData()).pipe(
        Effect.orElseSucceed(() => null)
      );
      const shared: SharedText = {};
      for (const field of SHARE_TEXT_FIELDS) {
        const value = form?.get(field);
        if (typeof value === "string") {
          shared[field] = value;
        }
      }
      const hadFiles =
        form === null ||
        form
          .getAll(SHARE_FILES_FIELD)
          .some((file) => typeof file !== "string" && file.size > 0);
      const path = shareLibraryPath(
        shared,
        hadFiles ? SHARE_FILES_MISSING : undefined
      );
      return Response.redirect(new URL(path, request.url), 303);
    })
  );
}

export function handleShareVisit(request: Request): Response {
  return Response.redirect(new URL(`${APP_BASE_PATH}/`, request.url), 303);
}

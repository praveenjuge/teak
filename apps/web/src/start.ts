import { isNotFound, isRedirect } from "@tanstack/react-router";
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { Effect } from "effect";
import { reportServerError } from "@/server/errorReport";
import { runWeb } from "@/server/runtime";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const isNavigationAnswer = (error: unknown): boolean =>
  isRedirect(error) || isNotFound(error);

// Start answers a server function that throws with an error response, so
// the error never reaches server.ts; it is reported here instead. Redirects
// and not-founds are answers, not failures.
const functionErrorMiddleware = createMiddleware({ type: "function" }).server(
  ({ next }) =>
    runWeb(
      Effect.tryPromise(() => next()).pipe(
        Effect.catch(({ cause }) => {
          if (!isNavigationAnswer(cause)) {
            reportServerError(cause, getRequest());
          }
          return Effect.die(cause);
        })
      )
    )
);

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware],
  functionMiddleware: [functionErrorMiddleware],
}));

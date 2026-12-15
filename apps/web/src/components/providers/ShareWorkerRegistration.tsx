import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { listen, useScoped } from "@/lib/scoped";

/**
 * Registers `/app/sw.js`, which only receives shares from the system share sheet
 * once the web app is installed. It runs on every page, so the worker is in
 * place before the first share.
 */
export function ShareWorkerRegistration() {
  useScoped(() => {
    if (!("serviceWorker" in navigator)) {
      return Effect.void;
    }
    const register = Effect.tryPromise(() =>
      navigator.serviceWorker.register(`${APP_BASE_PATH}/sw.js`, {
        scope: `${APP_BASE_PATH}/`,
      })
    ).pipe(Effect.ignore);
    if (document.readyState === "complete") {
      return Effect.forkDetach(register);
    }
    return listen(window, "load", () => Effect.runFork(register), {
      once: true,
    });
  }, []);
  return null;
}

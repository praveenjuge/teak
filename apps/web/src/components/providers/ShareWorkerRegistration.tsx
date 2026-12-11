import { Effect } from "effect";
import { listen, useScoped } from "@/lib/scoped";

/**
 * Registers `/sw.js`, which only receives shares from the system share sheet
 * once the web app is installed. It runs on every page, so the worker is in
 * place before the first share.
 */
export function ShareWorkerRegistration() {
  useScoped(() => {
    if (!("serviceWorker" in navigator)) {
      return Effect.void;
    }
    // Without it, shares still reach /share, which keeps their text.
    const register = Effect.tryPromise(() =>
      navigator.serviceWorker.register("/sw.js", { scope: "/" })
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

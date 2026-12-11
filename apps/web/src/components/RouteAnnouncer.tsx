import { useRouter } from "@tanstack/react-router";
import { Effect, Queue, Stream } from "effect";
import { useState } from "react";
import { useScoped } from "@/lib/scoped";

// Long enough for the new page's head and any title set in an effect to land.
const SETTLE_MS = 100;

/**
 * Tells screen readers which page a client-side navigation opened, the way a
 * full page load would: it reads the tab title once the new page has
 * rendered, falling back to its first heading, then to the path. A search or
 * hash change on the same page isn't announced.
 */
export function RouteAnnouncer() {
  const router = useRouter();
  const [announcement, setAnnouncement] = useState("");
  useScoped(
    () =>
      Stream.callback<string>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const push = ({
              toLocation,
            }: {
              toLocation: { pathname: string };
            }) => Queue.offerUnsafe(queue, toLocation.pathname);
            return [
              router.subscribe("onResolved", push),
              router.subscribe("onRendered", push),
            ];
          }),
          (unsubscribers) =>
            Effect.sync(() => {
              for (const unsubscribe of unsubscribers) {
                unsubscribe();
              }
            })
        )
      ).pipe(
        // Compared with the path last announced, kept here: the router's own
        // `pathChanged` compares with the last resolved location, which a
        // quick run of replaced URLs (typing in a search field) can leave
        // behind.
        Stream.prepend([router.state.location.pathname]),
        Stream.changes,
        Stream.drop(1),
        Stream.debounce(SETTLE_MS),
        Stream.runForEach((pathname) =>
          Effect.sync(() =>
            setAnnouncement(
              document.title ||
                document.querySelector("main h1, h1")?.textContent?.trim() ||
                pathname
            )
          )
        ),
        Effect.forkScoped
      ),
    [router]
  );
  return (
    <p aria-atomic="true" aria-live="assertive" className="sr-only">
      {announcement}
    </p>
  );
}

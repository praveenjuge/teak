import { Effect } from "effect";
import { pageTitle } from "@/lib/pageTitle";
import { observeMutations, useScopedLayout } from "@/lib/scoped";

/**
 * Names the tab after something only the page knows once it has loaded (a
 * folder's name, a link that's gone), and again when it changes, so the
 * browser's tab and the route announcer never keep a generic or stale name.
 * Null leaves the title the route's `head` set.
 *
 * On a client-side navigation the route's `head` ("Folder") can be written
 * after the name is already known, so the title is held while the page is
 * shown: a later write to `<head>` is put back. A layout effect lets go
 * in the same commit that leaves the page, before the next route's title.
 */
export function useDocumentTitle(name: string | null | undefined) {
  useScopedLayout(() => {
    if (!name) {
      return Effect.void;
    }
    const title = pageTitle(name);
    const apply = () => {
      if (document.title !== title) {
        document.title = title;
      }
    };
    return Effect.sync(apply).pipe(
      Effect.andThen(
        observeMutations(document.head, apply, {
          characterData: true,
          childList: true,
          subtree: true,
        })
      )
    );
  }, [name]);
}

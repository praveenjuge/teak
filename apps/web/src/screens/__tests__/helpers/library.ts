import { createAppTransport } from "@/__tests__/helpers/appTransport";
import { draw, openPage } from "@/__tests__/helpers/page";
import { testRouter } from "@/__tests__/helpers/router";
import type { LibraryView } from "@/lib/libraryViews";

/** A library page at `url`, over its own transport and router. */
export async function createLibrary(url = "/") {
  const transport = await createAppTransport();
  const { runComposer } = await import("@/components/forms/composerState");
  const { routerAtom } = await import("@/lib/routerAtom");
  const { LibraryScreen } = await import("@/screens/LibraryScreen");
  const router = testRouter(url);
  transport.client.registry.set(routerAtom, router.router);
  const library = (view: LibraryView = "all") => draw(LibraryScreen, { view });
  /** The library in `container`, with what the app runs behind it. */
  const open = (container: Element) => {
    const page = openPage(container, transport.client);
    page.run(runComposer);
    page.show(library());
    return page;
  };
  return { library, open, router, transport };
}

import { createAppTransport } from "@/__tests__/helpers/appTransport";
import { Running } from "@/__tests__/helpers/Running";
import { TestRouter, testRouter } from "@/__tests__/helpers/router";
import type { LibraryView } from "@/lib/libraryViews";

/** A library page at `url`, over its own transport and router. */
export async function createLibrary(url = "/") {
  const transport = await createAppTransport();
  const { runComposer } = await import("@/components/forms/composerState");
  const { routerAtom } = await import("@/lib/routerAtom");
  const { LibraryRoute } = await import("@/screens/LibraryRoute");
  const router = testRouter(url);
  transport.client.registry.set(routerAtom, router);
  const Library = ({ view }: { view?: LibraryView }) => (
    <TestRouter router={router}>
      <transport.Provider>
        <Running effect={runComposer}>
          <LibraryRoute view={view} />
        </Running>
      </transport.Provider>
    </TestRouter>
  );
  return { Library, router, transport };
}

import { createAppTransport } from "@/__tests__/helpers/appTransport";
import { EffectView } from "@/__tests__/helpers/EffectView";
import { Running } from "@/__tests__/helpers/Running";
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
  const Library = ({ view = "all" }: { view?: LibraryView }) => (
    <transport.Provider>
      <Running effect={runComposer}>
        <EffectView component={LibraryScreen} props={{ view }} />
      </Running>
    </transport.Provider>
  );
  return { Library, router, transport };
}

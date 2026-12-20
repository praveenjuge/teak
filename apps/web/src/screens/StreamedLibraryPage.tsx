import { type ReactNode, Suspense, use } from "react";
import { PathPageSkeleton } from "@/components/app-shell/AppShellSkeleton";
import { type DehydratedEntry, useAppStore } from "@/lib/appStore";
import type { PageLoad } from "@/lib/pageQueries";

// Each streamed answer goes into the store once, however often React
// renders the screen while it hydrates.
const stored = new WeakSet<readonly DehydratedEntry[]>();

function AwaitScreen({
  children,
  screen,
}: {
  children: ReactNode;
  screen: Promise<readonly DehydratedEntry[]>;
}) {
  const answers = use(screen);
  const store = useAppStore();
  if (!stored.has(answers)) {
    stored.add(answers);
    // Before the screen's first render, so the browser renders the same
    // cards the server streamed (no hydration mismatch).
    store.hydrate(answers);
  }
  return children;
}

/**
 * A library page whose screen streams (`streamedPageLoad`): on a page load
 * the sidebar and the page's skeleton paint at once, and the screen renders
 * when its first reads arrive. After that, and on a navigation in the
 * browser, it renders the screen as it is.
 */
export function StreamedLibraryPage({
  children,
  load,
}: {
  children: ReactNode;
  load: PageLoad | undefined;
}) {
  if (!load?.screen) {
    return children;
  }
  return (
    <Suspense fallback={<PathPageSkeleton />}>
      <AwaitScreen screen={load.screen}>{children}</AwaitScreen>
    </Suspense>
  );
}

import { EffectView } from "@/components/ui/EffectView";
import { placeKey } from "@/lib/libraryPage/screen";
import type { LibraryView } from "@/lib/libraryViews";
import { LibraryScreen } from "./LibraryScreen";

/** `LibraryScreen` for a React route, until the router is Effect UI's. */
export function LibraryRoute({
  folderId,
  view = "all",
}: {
  folderId?: string;
  view?: LibraryView;
}) {
  return (
    <EffectView
      component={LibraryScreen}
      key={placeKey({ folderId, view })}
      props={{ folderId, view }}
    />
  );
}

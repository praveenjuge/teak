import { useAtomValue } from "@effect/atom-react";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { GlobalFileDropOverlay } from "@/components/feedback/GlobalFileDropOverlay";
import { EffectView } from "@/components/ui/EffectView";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { runUploads } from "@/lib/upload/uploads";
import { draggingFilesAtom, runFileDropZone } from "./fileDropZone";

/** Takes files into the library, from anywhere on the page. */
export function GlobalFileDropProvider({ children }: { children: ReactNode }) {
  useAppScoped(() => Effect.andThen(runUploads, runFileDropZone), []);
  const dragging = useAtomValue(draggingFilesAtom);
  return (
    <>
      {children}
      {dragging ? (
        <EffectView component={GlobalFileDropOverlay} props={{}} />
      ) : null}
    </>
  );
}

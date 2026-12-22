import { EffectView } from "@/components/ui/EffectView";
import type { AddCardControls } from "./AddCardActions";
import { NewActions } from "./NewActions";

/** The phone header's New button. */
export function NewMenu({
  controls,
  className,
}: {
  controls: AddCardControls;
  className: string;
}) {
  return (
    <EffectView
      component={NewActions}
      onEmit={(event) => {
        if (event._tag === "Picked") {
          controls[event.value]?.();
        }
      }}
      props={{
        add: {
          canStartRecording: controls.canStartRecording,
          isUploading: controls.isUploading,
          newNote: controls.newNote !== undefined,
        },
        className,
        phone: true,
      }}
    />
  );
}

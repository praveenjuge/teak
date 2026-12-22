import { useAtomValue } from "@effect/atom-react";
import { Effect } from "effect";
import { type ReactNode, useMemo } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useAppFire, useAppScoped } from "@/lib/appStore/useAppEffects";
import { onDemand } from "@/lib/lazyWithPreload";
import { attempt } from "@/lib/scoped";
import { addCardActions, addStateAtom, answerLibraryCommands } from "./addCard";
import { ComposerProvider } from "./ComposerProvider";
import { NewButton } from "./NewButton";
import { recorderAtom, runRecorder } from "./recorder";

const RecordingDialog = onDemand<{ open: boolean }>(
  Effect.map(
    Effect.tryPromise(() => import("./RecordingDialog")),
    ({ RecordingDialog: component }) =>
      () => <EffectView component={component} props={{}} />
  )
);

/** Keeps what adding a card needs while the signed-in app is open. */
export function AddCardProvider({ children }: { children: ReactNode }) {
  const recording = useAtomValue(recorderAtom, ({ open }) => open);
  useAppScoped(
    () =>
      Effect.andThen(
        runRecorder(attempt(RecordingDialog.preload)),
        answerLibraryCommands
      ),
    []
  );
  return (
    <>
      <ComposerProvider>{children}</ComposerProvider>
      <RecordingDialog open={recording} />
    </>
  );
}

const useAddCardActions = () => {
  const fire = useAppFire();
  return useMemo(
    () => ({
      newNote: () => fire(addCardActions.newNote),
      recordAudio: () => fire(addCardActions.recordAudio),
      uploadFiles: () => fire(addCardActions.uploadFiles),
    }),
    [fire]
  );
};

/** What New can do now, and does, for the sidebar. */
export const useAddCardControls = () => ({
  ...useAtomValue(addStateAtom),
  ...useAddCardActions(),
});

export function AddCardButton() {
  const actions = useAddCardActions();
  return (
    <EffectView
      component={NewButton}
      onEmit={({ value }) => actions[value]()}
      props={{}}
    />
  );
}

import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useContext, useRef } from "react";
import {
  type CommandHandler,
  handleLibraryCommand,
  type LibraryCommand,
} from "@/lib/libraryCommands";
import { useScoped } from "@/lib/scoped";

/** Answers a library command while a React view is mounted. */
export function useLibraryCommand(
  command: LibraryCommand,
  handler: CommandHandler
) {
  const registry = useContext(RegistryContext);
  const latest = useRef(handler);
  useScoped(() =>
    Effect.sync(() => {
      latest.current = handler;
    })
  );
  useScoped(
    () =>
      Effect.provideService(
        handleLibraryCommand(command, () => latest.current()),
        AtomRegistry.AtomRegistry,
        registry
      ),
    [command, registry]
  );
}

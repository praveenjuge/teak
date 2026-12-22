import { Effect } from "effect";
import { useRef } from "react";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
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
  const latest = useRef(handler);
  useScoped(() =>
    Effect.sync(() => {
      latest.current = handler;
    })
  );
  useAppScoped(
    () => handleLibraryCommand(command, () => latest.current()),
    [command]
  );
}

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Effect, Exit, Fiber, Layer } from "effect";
import { CliConfig, type CliError, CliOutput, Command } from "effect/cli";
import { CommandFailed } from "./commandKit";
import {
  InputProblemsError,
  InterruptedError,
  InvalidArgumentError,
  MissingInputError,
} from "./errors";
import {
  completions,
  describeCli,
  describeCommand,
  rootHelpFooter,
} from "./help";
import { text } from "./i18n";
import { BUILT_INS, SHORTCUTS, teak } from "./program";
import {
  clearProgress,
  EXIT,
  exitCodeFor,
  interruptedNext,
  VERSION,
  write,
  writeError,
} from "./runtime";
import { updateNotice } from "./update";

export { getUploadFileInfo, mimeFor } from "./files";
export { formatCardLine } from "./format";
export { completions } from "./help";
export {
  parseDateRange,
  parseMode,
  parseSeed,
  parseSort,
  queryOptions,
} from "./options";
export { changesData, SHORTCUTS } from "./program";
export { bulkItems, formatBulkResult, listingJson } from "./work";

export const program = teak;

const wantsJson = (argv: readonly string[]) => {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
};

const exclusionWord = (args: readonly string[]) => {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).find((word) =>
    /^-[^-].+/.test(word)
  );
};

const isMissing = (error: CliError.CliError) =>
  error._tag === "MissingArgument" ||
  error._tag === "MissingOption" ||
  (error._tag === "InvalidValue" && error.value === "");

const usageError = (
  errors: readonly CliError.CliError[],
  command: string,
  args: readonly string[]
): { error: InvalidArgumentError; usageNext?: string } => {
  const exclusion = exclusionWord(args);
  if (
    /(^| )search$/.test(command) &&
    exclusion &&
    errors.some((error) => error._tag === "UnrecognizedOption")
  ) {
    return {
      error: new InvalidArgumentError(
        text("usage.unrecognizedFlag", { flag: exclusion, command })
      ),
      usageNext: text("usage.searchHint", {
        quoted: 'teak search "design -tag:old"',
        dashed: "teak search -- -tag:old",
      }),
    };
  }
  const [first] = errors;
  if (errors.length === 1 && first) {
    return {
      error: isMissing(first)
        ? new MissingInputError(first.message)
        : new InvalidArgumentError(first.message),
    };
  }
  return {
    error: new InputProblemsError(errors.map((error) => error.message)),
  };
};

const colors = () =>
  Boolean(process.stdout.isTTY) &&
  !process.env.NO_COLOR &&
  process.env.TERM !== "dumb";

const presenter = (json: boolean): CliOutput.Presenter => ({
  present: (event) =>
    Effect.sync(() => {
      if (event._tag === "Version") {
        process.stdout.write(`${event.version}\n`);
        return;
      }
      if (event._tag !== "Help") {
        return;
      }
      const path = event.commandPath.slice(1).join(" ");
      if (json) {
        if (event.reason === "Requested") {
          write(
            path === ""
              ? describeCli(teak, SHORTCUTS)
              : describeCommand(teak, path, SHORTCUTS),
            { json: true }
          );
        }
        return;
      }
      const formatter = CliOutput.defaultFormatter({ colors: colors() });
      const text = [
        formatter.formatHelpDoc(event.helpDoc),
        ...(path === "" ? ["", rootHelpFooter()] : []),
      ].join("\n");
      (event.reason === "Requested" ? process.stdout : process.stderr).write(
        `${text}\n`
      );
    }),
});

const SIGNAL_EXIT_CODES: Partial<Record<NodeJS.Signals, number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
};

const stopOnSignals = (json: boolean) => {
  for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
    process.once(signal as NodeJS.Signals, () => {
      clearProgress();
      writeError(new InterruptedError(interruptedNext()), { json });
      process.exit(code);
    });
  }
};

const isShowHelp = (error: unknown): error is CliError.ShowHelp =>
  typeof error === "object" &&
  error !== null &&
  (error as { _tag?: unknown })._tag === "ShowHelp";

const report = (error: unknown, args: readonly string[], json: boolean) => {
  if (isShowHelp(error)) {
    const command = error.commandPath.slice(1).join(" ");
    if (error.errors.length === 0) {
      // Its help is already on stderr; with --json, one error line instead.
      if (json) {
        writeError(
          new MissingInputError(
            text("usage.missingSubcommand", {
              command: error.commandPath.join(" "),
            })
          ),
          { json },
          { command }
        );
      }
      return EXIT.usage;
    }
    const usage = usageError(error.errors, command, args);
    writeError(
      usage.error,
      { json },
      {
        ...(command ? { command } : {}),
        ...(usage.usageNext ? { usageNext: usage.usageNext } : {}),
      }
    );
    return EXIT.usage;
  }
  if (error instanceof CommandFailed) {
    clearProgress();
    writeError(
      error.cause,
      { ...error.options, json: error.options.json === true || json },
      { command: error.command, ...(error.ids ? { ids: error.ids } : {}) }
    );
    return exitCodeFor(error.cause);
  }
  clearProgress();
  writeError(error, { json });
  return exitCodeFor(error);
};

const layer = (json: boolean) =>
  Layer.mergeAll(
    NodeServices.layer,
    CliConfig.layer({ builtIns: BUILT_INS }),
    Layer.succeed(CliOutput.Presenter, presenter(json))
  );

export const runTeak = (args: readonly string[]) => {
  const json = wantsJson(args);
  const parse = Command.runWith(teak, { version: VERSION })(
    args
  ) as Effect.Effect<void, unknown, Command.Environment>;
  return parse.pipe(
    Effect.provide(layer(json)),
    Effect.exit,
    Effect.map((exit) => {
      if (Exit.isSuccess(exit)) {
        return typeof process.exitCode === "number" ? process.exitCode : 0;
      }
      const failure = Cause.findErrorOption(exit.cause);
      const error =
        failure._tag === "Some" ? failure.value : Cause.squash(exit.cause);
      return report(error, args, json);
    })
  );
};

const execute = Effect.fnUntraced(function* (argv: string[]) {
  const args = argv.slice(2);
  if (args[0] === "__complete") {
    const candidates = completions(teak, args.slice(1));
    if (candidates.length > 0) {
      process.stdout.write(`${candidates.join("\n")}\n`);
    }
    return;
  }
  const json = wantsJson(args);
  stopOnSignals(json);
  const notice = yield* Effect.forkChild(updateNotice(json));
  const code = yield* runTeak(args);
  if (code === 0) {
    const text = yield* Fiber.join(notice);
    if (text) {
      process.stderr.write(`${text}\n`);
    }
  } else {
    yield* Fiber.interrupt(notice);
  }
  process.exit(code);
});

export const run = (argv = process.argv) => Effect.runPromise(execute(argv));

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  await run();
}

import { describe, expect, test } from "bun:test";
import { bulkItemProblem } from "@teak/shared/cards/bulkItems";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result, Stream } from "effect";
import { TeakApiError } from "teak-sdk";
import {
  ConfirmationRequiredError,
  describeError,
  ERROR_REASONS,
  formatErrorText,
  InterruptedError,
  InvalidArgumentError,
} from "./errors";
import {
  displayWidth,
  formatCardLine,
  formatCardTable,
  formatTagRows,
} from "./format";
import { commandPaths, completions, EXAMPLES, findCommand } from "./help";
import { changesData, program, SHORTCUTS } from "./index";
import { collectPages } from "./library";
import { canPrompt, isAgent, isInteractive, type ModeInput } from "./mode";
import { parseDuration, parseTime } from "./options";
import { selectFields, unknownFields } from "./runtime";
import { terminalText } from "./terminal";
import { checkForUpdate, isNewer } from "./update";

const tty = (env: Record<string, string> = {}): ModeInput => ({
  env,
  stderrTTY: true,
  stdinTTY: true,
  stdoutTTY: true,
});

describe("modes", () => {
  test("a person at a terminal can be asked and shown tips", () => {
    expect(canPrompt(tty())).toBe(true);
    expect(isInteractive(tty())).toBe(true);
  });

  test.each(["CLAUDECODE", "AI_AGENT", "CURSOR_AGENT", "GEMINI_CLI", "CI"])(
    "%s never prompts, even in a terminal",
    (name) => {
      expect(canPrompt(tty({ [name]: "1" }))).toBe(false);
      expect(isInteractive(tty({ [name]: "1" }))).toBe(false);
    }
  );

  test("a variable set to 0 or false doesn't count", () => {
    expect(isAgent(tty({ CLAUDECODE: "0", AI_AGENT: "false" }))).toBe(false);
  });

  test("a pipe on stdin can't answer a prompt", () => {
    expect(canPrompt({ ...tty(), stdinTTY: false })).toBe(false);
  });
});

describe("times and durations", () => {
  const now = Date.UTC(2026, 10, 5, 12);

  test.each([
    ["2026-01-01", Date.UTC(2026, 0, 1)],
    ["2026-01-01T09:30:00Z", Date.UTC(2026, 0, 1, 9, 30)],
    ["1767225600000", 1_767_225_600_000],
    ["30m", now - 30 * 60_000],
    ["2h", now - 2 * 3_600_000],
    ["3d", now - 3 * 86_400_000],
    ["1w", now - 7 * 86_400_000],
  ])("%s is a time", (value, expected) => {
    expect(parseTime(value, now)).toEqual(Result.succeed(expected));
  });

  test.each(["soon", "", "-5", "2026-13-45", "3 days"])(
    "%p is not a time",
    (value) => {
      expect(Result.getFailure(parseTime(value, now))).toMatchObject({
        value: expect.any(InvalidArgumentError),
      });
    }
  );

  test.each([
    ["90s", 90_000],
    ["10m", 600_000],
    ["1h", 3_600_000],
    ["45", 45_000],
  ])("%s is a duration", (value, expected) => {
    expect(parseDuration(value)).toEqual(Result.succeed(expected));
  });

  test.each(["0", "-1m", "1d", "soon"])("%p is not a duration", (value) => {
    expect(Result.getFailure(parseDuration(value))).toMatchObject({
      value: expect.any(InvalidArgumentError),
    });
  });
});

describe("errors", () => {
  const context = { apiUrl: "https://teakvault.com/api" };

  test("a rate limit says how long to wait", () => {
    const now = Date.UTC(2026, 0, 1);
    const report = describeError(
      new TeakApiError("RATE_LIMITED", undefined, { retryAt: now + 180_000 }),
      { ...context, now }
    );
    expect(report.next).toBe("Try again in 3 minutes.");
    expect(report.retryAt).toBe(now + 180_000);
  });

  test("a network failure names the API it tried", () => {
    expect(
      describeError(new TeakApiError("NETWORK_ERROR"), context).next
    ).toContain("https://teakvault.com/api");
  });

  test("the sign-in step isn't said twice", () => {
    const report = describeError(new TeakApiError("AUTH_REQUIRED"), context);
    expect(report.next).toContain("teak login");
    expect(formatErrorText(report).split("teak login")).toHaveLength(2);
  });
});

describe("output", () => {
  test("--fields keeps keys of each item, of each element, or of one result", () => {
    const page = {
      items: [{ id: "a", type: "text", url: null }],
      pageInfo: { nextCursor: null },
    };
    expect(selectFields(page, ["id", "url"])).toEqual({
      items: [{ id: "a", url: null }],
      pageInfo: { nextCursor: null },
    });
    expect(selectFields([{ id: "a", type: "x" }], ["id"])).toEqual([
      { id: "a" },
    ]);
    expect(selectFields({ id: "a", type: "x" }, ["type"])).toEqual({
      type: "x",
    });
    expect(selectFields({ id: "a" }, undefined)).toEqual({ id: "a" });
  });
});

describe("--all", () => {
  it.live(
    "stops at the cap and keeps the cursor, so the listing isn't called complete",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const pages = Stream.fromEffectRepeat(
          Effect.sync(() => {
            calls += 1;
            return {
              items: [{ id: `c${calls}` }],
              pageInfo: { hasMore: true, nextCursor: `n${calls}` },
            } as never;
          })
        );
        const page = yield* collectPages(pages, true, 3);
        expect(calls).toBe(3);
        expect(page.items).toHaveLength(3);
        expect(page.pageInfo).toEqual({ hasMore: true, nextCursor: "n3" });
      })
  );
});

// Splits an example the way a shell would: spaces, and '…' or "…" quoting.
const words = (line: string) =>
  [...line.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? ""
  );

type Spec = ReturnType<typeof findCommand>["spec"];

const knownOptions = (spec: Spec) => {
  const known = new Set<string>();
  for (const flag of spec.flags) {
    known.add(`--${flag.name}`);
    if (flag.negation) {
      known.add(
        flag.negation.startsWith("-") ? flag.negation : `--${flag.negation}`
      );
    }
    for (const alias of flag.aliases) {
      known.add(alias.length === 1 ? `-${alias}` : `--${alias}`);
    }
  }
  return known;
};

const takesValue = (spec: Spec, token: string) =>
  spec.flags.some(
    (flag) =>
      flag.type._tag !== "Boolean" &&
      [flag.name, ...flag.aliases].includes(token.replace(/^--?/, ""))
  );

describe("help", () => {
  const examples = Object.entries(EXAMPLES).flatMap(([path, lines]) =>
    lines.map((line) => [path, line] as const)
  );

  test.each(examples)("%s: %s parses", (path, line) => {
    const tokens = words(line);
    expect(tokens[0]).toBe("teak");
    const rest = tokens.slice(1);
    const { consumed, path: found, spec } = findCommand(program, rest);
    if (path !== "") {
      const depth = path.split(" ").length;
      expect(findCommand(program, rest.slice(0, depth)).path).toBe(path);
    }
    expect(consumed).toBe(found === "" ? 0 : found.split(" ").length);
    const known = knownOptions(spec);
    const positionals: string[] = [];
    const args = rest.slice(consumed);
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index] ?? "";
      if (token === ">>" || token === ">") {
        break;
      }
      if (token.startsWith("-") && token !== "-") {
        expect(known).toContain(token);
        if (takesValue(spec, token)) {
          index += 1;
        }
      } else {
        positionals.push(token);
      }
    }
    const declared = spec.arguments;
    const required = declared.filter((argument) => argument.required).length;
    expect(positionals.length).toBeGreaterThanOrEqual(required);
    if (!declared.at(-1)?.variadic) {
      expect(positionals.length).toBeLessThanOrEqual(declared.length);
    }
  });

  test("every visible command has examples", () => {
    const missing = commandPaths(program).filter(
      (path) => !(path in SHORTCUTS || EXAMPLES[path]?.length)
    );
    expect(missing).toEqual([]);
  });

  test("each shortcut takes exactly the arguments and options of its cards command", () => {
    const shape = (spec: Spec) => ({
      arguments: spec.arguments.map((argument) => [
        argument.name,
        argument.required,
        argument.variadic !== undefined,
      ]),
      options: spec.flags
        .map((flag) => `${flag.name} ${flag.aliases.join(",")} ${flag.hidden}`)
        .sort(),
    });
    for (const [shortcut, name] of Object.entries(SHORTCUTS)) {
      const top = findCommand(program, [shortcut]).spec;
      const canonical = findCommand(program, ["cards", name]).spec;
      expect({ shortcut, ...shape(top) }).toEqual({
        shortcut,
        ...shape(canonical),
      });
    }
  });
});

describe("completion", () => {
  test("suggests subcommands, then options of the command so far", () => {
    expect(completions(program, ["ca"])).toEqual(["cards"]);
    expect(completions(program, ["cards", "un"])).toEqual([
      "unarchive",
      "unfavorite",
      "unpin",
    ]);
    expect(completions(program, ["tags", "delete", "--d"])).toEqual([
      "--dry-run",
    ]);
    expect(completions(program, ["ls", "--js"])).toEqual(["--json"]);
  });

  test("leaves out hidden names", () => {
    expect(completions(program, ["tags", "r"])).toEqual(["remove", "rename"]);
    expect(completions(program, ["fav", "x", "--re"])).toEqual([]);
  });
});

describe("bulk dry run", () => {
  test.each([
    ["create", { content: "a note" }, null],
    ["create", { url: "https://example.com" }, null],
    ["create", { cardType: "text", content: "" }, null],
    [
      "create",
      { content: "  " },
      "Each create item must include `content` or `url`",
    ],
    [
      "create",
      { tags: ["x"] },
      "Each create item must include `content` or `url`",
    ],
    ["update", { cardId: "c1", notes: null }, null],
    [
      "update",
      { cardId: "c1" },
      "Each update item must include content, url, notes or tags",
    ],
    ["addTags", { cardId: "c1", tags: ["a"] }, null],
    ["removeTags", { cardId: "c1", tags: [] }, "Name at least one tag"],
    ["archive", { cardId: "" }, "Each bulk item must include a valid `cardId`"],
    ["delete", [], "Each bulk item must be an object"],
  ] as const)("%s %j", (operation, item, problem) => {
    expect(bulkItemProblem(operation, item)).toBe(problem);
  });
});

describe("terminal text", () => {
  test("keeps printable text, newlines and tabs, and drops control characters", () => {
    const esc = String.fromCharCode(27);
    expect(terminalText(`a${esc}]8;;https://x${esc}\\b\tc\r\nd\re`)).toBe(
      "a]8;;https://x\\b\tc\nd\ne"
    );
    expect(terminalText(`x${String.fromCharCode(0x9b)}31m`)).toBe("x31m");
    expect(terminalText("Café ☕ 日本")).toBe("Café ☕ 日本");
  });
});

describe("card table", () => {
  const row = (id: string, content: string, tags: string[] = []) => ({
    content,
    createdAt: Date.now() - 3 * 60 * 60 * 1000,
    id,
    tags,
    type: "text",
  });

  test("a link saved again is as old as its last save, not its first", () => {
    const createdAt = Date.now() - 400 * 24 * 60 * 60 * 1000;
    const resaved = {
      ...row("card_re", "https://example.com/resaved"),
      createdAt,
      savedAt: Date.now() - 2 * 60 * 1000,
    };
    const lines = formatCardTable([resaved], false).split("\n");
    expect(lines[1]).toEndWith("  2m");
    expect(formatCardLine(resaved)).toEndWith("  2m");
    expect(formatCardTable([resaved], true)).toContain(
      `\t${new Date(createdAt).toISOString()}`
    );
  });
});

describe("tag list", () => {
  test("wide and combining characters still line up", () => {
    const rows = formatTagRows(
      [
        { count: 4, name: "デザイン" },
        { count: 2, name: "café" },
        { count: 1, name: "🎨art" },
        { count: 9, name: "plain-tag" },
      ],
      false
    );
    expect(rows.map((row) => displayWidth(row))).toEqual([12, 12, 12, 12]);
    expect(displayWidth("cafe\u0301")).toBe(4);
    expect(displayWidth("👩‍💻")).toBe(2);
    expect(displayWidth("brand™")).toBe(6);
    expect(displayWidth("↔")).toBe(1);
    expect(displayWidth("❤️")).toBe(2);
  });
});

describe("update check", () => {
  const DAY = 24 * 60 * 60 * 1000;
  test("compares major, minor and patch as numbers", () => {
    expect(isNewer("1.0.10", "1.0.9")).toBe(true);
    expect(isNewer("1.0.9", "1.0.9")).toBe(false);
    expect(isNewer("1.0.8", "1.0.9")).toBe(false);
    expect(isNewer("2.0.0-beta.1", "1.9.9")).toBe(true);
  });

  it.live("asks at most once a day and says so at most once a day", () =>
    Effect.gen(function* () {
      let asked = 0;
      const fetchLatest = Effect.sync(() => {
        asked += 1;
        return "1.0.99";
      });
      const first = yield* checkForUpdate({
        current: "1.0.93",
        fetchLatest,
        now: 10 * DAY,
        state: {},
      });
      expect(first.notice).toBe(
        "teak-cli 1.0.99 is out (you have 1.0.93). Update with: npm install -g teak-cli@latest"
      );
      const later = yield* checkForUpdate({
        current: "1.0.93",
        fetchLatest,
        now: 10 * DAY + 1000,
        state: first.state,
      });
      expect(later.notice).toBeUndefined();
      expect(asked).toBe(1);
      const tomorrow = yield* checkForUpdate({
        current: "1.0.93",
        fetchLatest,
        now: 11 * DAY,
        state: later.state,
      });
      expect(tomorrow.notice).toBeDefined();
      expect(asked).toBe(2);
    })
  );

  it.live(
    "says nothing when up to date or offline, and doesn't retry offline each run",
    () =>
      Effect.gen(function* () {
        const upToDate = yield* checkForUpdate({
          current: "1.0.99",
          fetchLatest: Effect.succeed("1.0.99"),
          now: DAY,
          state: {},
        });
        expect(upToDate.notice).toBeUndefined();
        const offline = yield* checkForUpdate({
          current: "1.0.93",
          fetchLatest: Effect.fail(new Error("offline")),
          now: DAY,
          state: {},
        });
        expect(offline.notice).toBeUndefined();
        expect(offline.state.checkedAt).toBe(DAY);
      })
  );
});

describe("error reasons", () => {
  test("each kind of failure has one stable reason", () => {
    const reason = (error: unknown) =>
      describeError(error, { apiUrl: "https://teakvault.com/api" }).reason;
    expect(reason(new TeakApiError("UNAUTHORIZED"))).toBe("login_required");
    expect(reason(new TeakApiError("CARD_LIMIT_REACHED"))).toBe(
      "limit_reached"
    );
    expect(reason(new TeakApiError("TIMEOUT"))).toBe("timed_out");
    expect(reason(new TeakApiError("NETWORK_ERROR"))).toBe("network");
    expect(reason(new ConfirmationRequiredError("add --yes"))).toBe(
      "confirmation_required"
    );
    expect(reason(new InterruptedError())).toBe("cancelled");
    expect(reason(new Error("boom"))).toBe("unknown");
    for (const error of [new InterruptedError(), new Error("x")]) {
      expect(ERROR_REASONS).toContain(reason(error));
    }
  });
});

describe("reads and changes", () => {
  test("a command changes data when it calls more than reads", () => {
    expect(changesData("cards get")).toBe(false);
    expect(changesData("ls")).toBe(false);
    expect(changesData("rm")).toBe(true);
    expect(changesData("tags rename")).toBe(true);
    expect(changesData("completion")).toBe(false);
  });
});

describe("unknown fields", () => {
  test("names the fields no record has, and the fields there are", () => {
    expect(
      unknownFields({ items: [{ id: 1, url: 2 }, { id: 3 }] }, ["id", "uri"])
    ).toEqual({ known: ["id", "url"], unknown: ["uri"] });
    // An empty listing can't say which names are wrong.
    expect(unknownFields({ items: [] }, ["anything"]).unknown).toEqual([]);
  });
});

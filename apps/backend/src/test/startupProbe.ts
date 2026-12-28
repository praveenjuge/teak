/**
 * Loads the Worker as a cold start does and prints, as JSON, every place that
 * asked for language rules (`Intl`, `toLocaleString`) while loading. Run by
 * src/startup/startup.test.ts in its own process: modules load once.
 */
import "./workersRuntime";

const uses: string[] = [];

const note = (what: string) => {
  // Loading turns stacks off (src/startup/quietDefinitions.ts).
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 12;
  const lines = new Error(what).stack?.split("\n") ?? [];
  Error.stackTraceLimit = limit;
  const caller = lines.find(
    (line) => line.includes("/") && !line.includes("startupProbe")
  );
  // The deployed bundle leaves the dev seed packs out (deployed.d.ts).
  if (!lines.some((line) => line.includes("/devSeed/"))) {
    uses.push(`${what} ${caller?.trim() ?? ""}`);
  }
};

const noted = <T extends object>(target: T, what: string): T =>
  new Proxy(target, {
    apply: (fn, self, args) => {
      note(what);
      return Reflect.apply(fn as never, self, args);
    },
    construct: (type, args, newTarget) => {
      note(what);
      return Reflect.construct(type as never, args, newTarget);
    },
  });

const watch = (owner: object, names: readonly string[], prefix: string) => {
  const parts = owner as Record<string, object>;
  for (const name of names) {
    parts[name] = noted(parts[name] as object, `${prefix}${name}`);
  }
};

watch(
  Intl,
  [
    "Collator",
    "DateTimeFormat",
    "ListFormat",
    "NumberFormat",
    "PluralRules",
    "RelativeTimeFormat",
    "Segmenter",
  ],
  "Intl."
);
watch(Number.prototype, ["toLocaleString"], "Number.");
watch(
  Date.prototype,
  ["toLocaleDateString", "toLocaleString", "toLocaleTimeString"],
  "Date."
);
watch(String.prototype, ["localeCompare"], "String.");

const { default: worker } = await import("../index");
process.stdout.write(
  JSON.stringify({ loaded: typeof worker.fetch === "function", uses })
);

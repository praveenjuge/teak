import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Browser } from "@e2e-dev/web";
import { Effect } from "effect";
import { env } from "./env";

/**
 * What no page of Teak may do, whatever a spec is about. Every test that
 * names `browser` is watched, and fails at its end if a page did one of these:
 *
 * - `error`: threw, left a promise rejected, or logged an error;
 * - `focus`: dropped the keyboard's place, because the focused element went
 *   and nothing took over;
 * - `shift`: moved what it had drawn while loading, before anyone touched it;
 * - `unusable`: ends the test with something axe calls serious: text too faint
 *   to read, a control without a name;
 * - `storm`: asked the server for the same address again and again.
 *
 * A spec that causes one on purpose says so with `expectProblem`.
 */
export type ProblemKind = "error" | "focus" | "shift" | "storm" | "unusable";

export interface Problem {
  readonly detail: string;
  readonly kind: ProblemKind;
}

/** Where a page keeps what it did, for the test's end or its next page. */
const KEPT = "teak-e2e-problems";

const LIMITS = {
  /** How long the focus may be nowhere: a closing dialog takes a moment. */
  focusMs: 1500,
  /** The score of one shift; Google calls 0.1 for a whole visit good. */
  shift: 0.1,
  /** The same request this many times within `stormMs`. */
  storm: 15,
  stormMs: 5000,
};

const expected = new WeakMap<Browser, { kind: ProblemKind; says: RegExp }[]>();

/** Lets this test's pages do what it is about, such as a refused request. */
export const expectProblem = (
  browser: Browser,
  kind: ProblemKind,
  says: RegExp
) => {
  expected.set(browser, [...(expected.get(browser) ?? []), { kind, says }]);
};

/** Runs in the page, before any of its own code. */
const watchPage = ([kept, limits, origin]: readonly [
  string,
  typeof LIMITS,
  string,
]) => {
  // The sign-in page and other sites aren't Teak's.
  if (location.origin !== origin) {
    return;
  }
  const report = (kind: ProblemKind, detail: string) => {
    const known = JSON.parse(sessionStorage.getItem(kept) ?? "[]") as Problem[];
    const problem = {
      detail: `${detail} (${location.pathname}${location.search})`,
      kind,
    };
    if (known.length < 20 && !known.some((a) => a.detail === problem.detail)) {
      sessionStorage.setItem(kept, JSON.stringify([...known, problem]));
    }
  };
  const tag = (node: Node | null) =>
    node instanceof Element
      ? (node.cloneNode(false) as Element).outerHTML.slice(0, 300)
      : (node?.nodeName ?? "something gone");
  const words = (value: unknown) =>
    value instanceof Error ? (value.stack ?? value.message) : String(value);
  addEventListener("error", ({ error, message }: ErrorEvent) => {
    // A missing picture has no message, and a size that settles a frame late
    // is no error, though browsers report it as one.
    if (message && !message.startsWith("ResizeObserver loop")) {
      report("error", `threw ${words(error ?? message)}`);
    }
  });
  addEventListener(
    "unhandledrejection",
    ({ reason }: PromiseRejectionEvent) => {
      report("error", `left a promise rejected: ${words(reason)}`);
    }
  );
  addEventListener(
    "securitypolicyviolation",
    (event: SecurityPolicyViolationEvent) => {
      report("error", `${event.violatedDirective} refused ${event.blockedURI}`);
    }
  );
  const { error: logError } = console;
  console.error = (...args: unknown[]) => {
    report("error", `logged ${args.map(words).join(" ")}`);
    logError(...args);
  };

  // A new page starts from its top, so only losing the place within one counts.
  let focused: Element | null = null;
  let page = "";
  let lostAt = 0;
  setInterval(() => {
    const now = document.activeElement;
    if (now && now !== document.body) {
      focused = now;
      page = location.pathname;
      lostAt = 0;
    } else if (page !== location.pathname) {
      focused = null;
    } else if (focused && !focused.isConnected && document.hasFocus()) {
      lostAt ||= performance.now();
      if (performance.now() - lostAt > limits.focusMs) {
        report("focus", `went with ${tag(focused)}`);
        focused = null;
        lostAt = 0;
      }
    } else {
      lostAt = 0;
    }
  }, 100);

  let touched = false;
  for (const type of ["pointerdown", "keydown", "wheel", "resize"]) {
    addEventListener(type, () => (touched = true), { capture: true });
  }
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const shift = entry as PerformanceEntry & {
        sources: { node: Node | null }[];
        value: number;
      };
      if (!touched && shift.value > limits.shift) {
        const moved = shift.sources.map(({ node }) => tag(node));
        report("shift", `${shift.value.toFixed(2)} by ${moved.join(", ")}`);
      }
    }
  }).observe({ buffered: true, type: "layout-shift" });

  const asked = new Map<string, number[]>();
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const { initiatorType, name, startTime } =
        entry as PerformanceResourceTiming;
      if (!["fetch", "xmlhttprequest"].includes(initiatorType)) {
        continue;
      }
      const times = [...(asked.get(name) ?? []), startTime].slice(
        -limits.storm
      );
      asked.set(name, times);
      if (
        times.length === limits.storm &&
        startTime - (times[0] ?? 0) < limits.stormMs
      ) {
        report("storm", `${limits.storm} times ${name}`);
      }
    }
  }).observe({ buffered: true, type: "resource" });
};

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8"
);

interface AxeFound {
  readonly help: string;
  readonly id: string;
  readonly impact?: string | null;
  readonly nodes: readonly {
    readonly any: readonly { readonly message: string }[];
    readonly html: string;
  }[];
}

/** Runs axe in the page now open. */
// eslint-disable-next-line teak/no-promise-code -- This runs in the page, which has no Effect runtime.
const scanPage = async (): Promise<{ detail: string }[]> => {
  const { axe } = globalThis as unknown as {
    axe: {
      run: (
        context: { exclude: string[][]; include: string[][] },
        options: object
      ) => Promise<{ violations: AxeFound[] }>;
    };
  };
  // What is behind a dialog or a note's own window can't be used anyway.
  const has = (selector: string) => document.querySelector(selector) !== null;
  const context = {
    exclude: has("[data-note-window]") ? [["[data-card-scroller]"]] : [],
    include: has('[data-slot="dialog-overlay"]')
      ? [['[role="dialog"], [role="alertdialog"]']]
      : [["html"]],
  };
  const { violations } = await axe.run(context, {
    resultTypes: ["violations"],
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
  });
  return violations
    .filter(({ impact }) => ["critical", "serious"].includes(impact ?? ""))
    .map(({ help, id, nodes }) => ({
      detail: `${id}: ${help} (${location.pathname}${location.search})\n${nodes
        .slice(0, 5)
        .map(
          ({ any, html }) => `  ${html.slice(0, 200)}\n    ${any[0]?.message}`
        )
        .join("\n")}`,
    }));
};

/** What the pages of every open tab did. */
const problemsOf = (browser: Browser) =>
  Effect.forEach(browser.tabs(), (tab) =>
    Effect.gen(function* () {
      if (!tab.isActive()) {
        yield* Effect.promise(() => tab.activate());
      }
      const text = yield* Effect.promise(() =>
        browser.evaluate((kept) => sessionStorage.getItem(kept) ?? "[]", KEPT)
      );
      return JSON.parse(text) as Problem[];
    }).pipe(
      // A closed tab, or a page with no storage.
      Effect.catchCause(() => Effect.succeed([]))
    )
  ).pipe(Effect.map((found) => found.flat()));

/**
 * What axe finds on the page the test ended on. The driver runs it, so the
 * app's Content-Security-Policy doesn't refuse it.
 */
const unusableNow = (browser: Browser) =>
  Effect.gen(function* () {
    const ready = yield* Effect.promise(() =>
      browser.evaluate(`(() => {
        if (location.origin !== ${JSON.stringify(new URL(env.appUrl).origin)}) return false;
        // A text on its way in is faint only for a moment.
        const still = new CSSStyleSheet();
        still.replaceSync("*, ::before, ::after { transition-duration: 0s !important; transition-delay: 0s !important }");
        document.adoptedStyleSheets.push(still);
        document.getAnimations().forEach((animation) => {
          try { animation.finish(); } catch {}
        });
        ${axeSource};
        return true;
      })()`)
    );
    if (ready !== true) {
      return [];
    }
    const found = yield* Effect.promise(() => browser.evaluate(scanPage));
    return found.map(({ detail }): Problem => ({ detail, kind: "unusable" }));
  }).pipe(
    // axe never ends on a page whose clock the test has stopped.
    Effect.timeout("5 seconds"),
    // A page that is closed or on its way elsewhere has nothing to check.
    Effect.catchCause(() => Effect.succeed([]))
  );

/**
 * Holds each answer to the page for up to 0.8 s, so they come late and out of
 * order. The daily run sets it, and a spec that fails under it has
 * found a race a phone would.
 */
export const slowAnswers = (browser: Browser) =>
  process.env.E2E_SLOW_ANSWERS
    ? Effect.promise(() =>
        browser.addInitScript(() => {
          // Kept from before a spec takes over the page's clock.
          const { fetch: ask, setTimeout: later } = globalThis;
          globalThis.fetch = Object.assign(
            (...args: Parameters<typeof ask>) => {
              const answer = ask(...args);
              // A refused one is told late too.
              answer.catch(() => undefined);
              // eslint-disable-next-line teak/no-promise-code -- This runs in the page, which has no Effect runtime.
              return new Promise<Response>((resolve) => {
                later(() => resolve(answer), Math.random() * 800);
              });
            },
            ask
          );
        })
      )
    : Effect.void;

/** Watches every page `browser` opens from here on. */
export const watchPages = (browser: Browser) =>
  Effect.gen(function* () {
    yield* Effect.promise(() =>
      browser.addInitScript(watchPage, [
        KEPT,
        LIMITS,
        new URL(env.appUrl).origin,
      ] as const)
    );
    return {
      /** What the pages did that the spec didn't say they would. */
      unexpected: Effect.gen(function* () {
        const allowed = expected.get(browser) ?? [];
        return [
          ...(yield* unusableNow(browser)),
          ...(yield* problemsOf(browser)),
        ].filter(
          ({ detail, kind }) =>
            !allowed.some((a) => a.kind === kind && a.says.test(detail))
        );
      }),
    };
  });

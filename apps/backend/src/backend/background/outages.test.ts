import { setSystemTime } from "bun:test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { SCRAPE_ELEMENTS } from "../../linkPreview/selectors";
import { buildSelectorResultsFromHtml, FilesOpError } from "../../protocol";
import {
  createFakeOps,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  textMetadataAnswer,
} from "../../test/cardProcessingKit";
import { createFakeStep } from "../../test/fakeStep";
import type { VaultBinding } from "../../test/fakeVault";
import { runQuickCard } from "../../workflows/cardProcessing/quick";
import { runCardProcessing } from "../../workflows/cardProcessing/run";
import { fakeCoreBindings } from "../test/coreBindings";
import { callVault } from "../test/fakeCore";
import { testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { type WatchedD1, watchedD1 } from "../test/watchedD1";
import { documents, writeV1 } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { queueObjectDeletion } from "../writes/outbox";
import { backgroundContext } from "./context";
import { outboxFlush, staleRunsReconcile } from "./dispatch";
import { dueVaultSweeps } from "./sweeps";
import { vaultSweeps } from "./vaultSweeps";

// Every service a saved card leans on, down in turn. The vault, its outbox
// and card processing are the real ones; only the services are faked. A card
// must save while one is down, and be finished by the time it has been back
// for a while, with nobody asking.

const SERVICES = [
  "Workers AI",
  "the link fetcher",
  "D1",
  "Workflows",
  "the queues",
] as const;
type Service = (typeof SERVICES)[number];

const HOUR_MS = 60 * 60 * 1000;
/** Longer than any step's own retries, and long enough for two sweeps. */
const OUTAGE_HOURS = 14;
const RECOVERY_HOURS = 12;

const PAGE_URL = "https://example.com/article";
const PAGE_HTML = `<html><head>
  <meta property="og:title" content="A good article">
</head><body></body></html>`;

let world: Scenario;
let d1: WatchedD1;
let now: number;
let hours: number;
let down: Service | null;
let bindings: ReturnType<typeof fakeCoreBindings>;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      d1 = watchedD1(world.d1);
      const global = testGlobal(d1.binding);
      world.stores.global = global;
      world.writeStores.global = global;
      now = Date.now();
      hours = 0;
      down = null;
      bindings = fakeCoreBindings({
        refuse: () => (down === "Workflows" ? "Workflows is down" : undefined),
      });
      const { OBJECT_DELETIONS: queue } = bindings.env;
      bindings.env.OBJECT_DELETIONS = {
        ...queue,
        sendBatch: (messages: Parameters<typeof queue.sendBatch>[0]) =>
          down === "the queues"
            ? Effect.runPromise(Effect.die(new Error("Queues is down")))
            : queue.sendBatch(messages),
      } as typeof queue;
      // The vault's first write reads its account from D1.
      const first = yield* save("The first note");
      // Creation times only move on, and an earlier test may have run ahead.
      now = Math.ceil(Math.max(now, cardOf(first)?.creationTime ?? 0)) + 1000;
      setSystemTime(now);
    })
  )
);

afterEach(() => {
  setSystemTime();
});

const bring = (service: Service | null) => {
  down = service;
  d1.down = service === "D1";
};

const save = Effect.fnUntraced(function* (content: string) {
  const saved = yield* writeV1(world, "createCard", { body: { content } });
  expect(saved.status).toBe(200);
  return saved.body.cardId as string;
});

const cardOf = (cardId: string) =>
  documents(world, vault.cards).find(({ id }) => id === cardId);

const unless = (service: Service, answer: OpAnswer) => (): OpAnswer =>
  down === service
    ? {
        throws: new FilesOpError({
          code: "INTERNAL",
          detail: `${service} is down`,
          retryable: true,
        }),
      }
    : answer;

const noDecision = {
  data: { decision: null, model: "@cf/cloudflare/clef", version: 1 },
};

const servedPage = unless("the link fetcher", {
  data: {
    charset: "utf-8",
    fetched: true,
    htmlGzipBase64: Bun.gzipSync(PAGE_HTML).toBase64(),
    pageUrl: PAGE_URL,
    selectors: buildSelectorResultsFromHtml(PAGE_HTML, SCRAPE_ELEMENTS),
    source: "static",
  },
});

const MISSING_PAGE: OpAnswer = {
  data: { fetched: false, reason: "http_error", status: 404 },
};

const { ops } = createFakeOps({
  "archive-page": unless("the link fetcher", {
    data: { reason: "too_large", status: "skipped" },
  }),
  "capture-screenshot": { data: { height: 900, width: 1440 } },
  "decide-card-type": unless("Workers AI", noDecision),
  "decide-link-category": unless("Workers AI", noDecision),
  "extract-article": { data: { status: "none" } },
  "extract-image-text": unless("Workers AI", { data: { text: "" } }),
  "fetch-link-page": (params) =>
    params.url === "https://example.com/missing" ? MISSING_PAGE : servedPage(),
  "generate-link-metadata": unless("Workers AI", textMetadataAnswer(["read"])),
  "generate-text-metadata": unless("Workers AI", textMetadataAnswer(["note"])),
});

const background = () =>
  backgroundContext(
    world.writeStores,
    {
      ...world.env,
      ...bindings.env,
      CORE: bindings.quickCore as never,
    },
    TEAK_USER,
    () => now
  );

/** Card processing's own calls, answered by the real vault code. */
const vaultCalls: VaultBinding = {
  call: (_vault, name, args, guard) =>
    Effect.runPromise(
      callVault(background(), { args, ...(guard ? { guard } : {}), name })
    ),
};

/** What the alarm does, and the runs it starts, until nothing is due. */
const work = Effect.fnUntraced(function* () {
  const env = testEnv();
  const deps = testDeps(env, vaultCalls, ops);
  for (;;) {
    yield* outboxFlush(background());
    yield* staleRunsReconcile(background());
    const quick = bindings.quickRuns.splice(0);
    const runs = bindings.runs.splice(0);
    if (quick.length + runs.length === 0) {
      return;
    }
    for (const run of quick) {
      yield* Effect.promise(() => runStep(runQuickCard(env, run, deps)));
    }
    for (const run of runs) {
      // A run that fails reports itself to the vault first.
      yield* Effect.promise(() =>
        runStep(
          runCardProcessing(
            {
              env,
              instanceId: run.id,
              params: run.params as never,
              step: createFakeStep().step,
            },
            deps
          )
        ).catch(() => null)
      );
    }
  }
});

/** The six-hourly tasks, but for the one that asks sites about old links. */
const SWEEPS = dueVaultSweeps(Date.UTC(2026, 11, 8, 7)).filter(
  (task) => task !== "sweepSavedLinks"
);

const pass = Effect.fnUntraced(function* (count: number) {
  for (let hour = 0; hour < count; hour += 1) {
    now += HOUR_MS;
    setSystemTime(now);
    hours += 1;
    if (hours % 6 === 0) {
      expect((yield* vaultSweeps(background(), SWEEPS)).failed).toEqual([]);
    }
    yield* work();
  }
});

describe("a card saved while a service is down", () => {
  for (const service of SERVICES) {
    it.live(`${service}: saves, and is finished once it is back`, () =>
      Effect.gen(function* () {
        bring(service);
        const note = yield* save("A note about trees");
        const link = yield* save(PAGE_URL);
        yield* work();
        yield* pass(OUTAGE_HOURS);
        expect(cardOf(note)?.content).toBe("A note about trees");
        expect(cardOf(link)?.url).toBe(PAGE_URL);

        bring(null);
        yield* pass(RECOVERY_HOURS);
        expect(cardOf(note)).toMatchObject({
          aiTags: ["note"],
          processingStatus: { metadata: { status: "completed" } },
        });
        expect(cardOf(link)).toMatchObject({
          aiTags: ["read"],
          metadata: {
            linkPreview: { status: "success", title: "A good article" },
          },
          metadataStatus: "completed",
          processingStatus: { metadata: { status: "completed" } },
        });
      })
    );
  }

  it.live("the queues: a file's deletion waits, and still happens", () =>
    Effect.gen(function* () {
      const key = "users/abc123/cards/card1/original/photo.png";
      bring("the queues");
      yield* background().writing((ctx) => queueObjectDeletion(ctx, [key]));
      yield* pass(OUTAGE_HOURS);
      expect(bindings.deletions).toEqual([]);
      bring(null);
      yield* pass(RECOVERY_HOURS);
      expect(bindings.deletions.flatMap(({ keys }) => keys)).toEqual([key]);
    })
  );

  it.live("a page that stays down is tried less and less, then left", () =>
    Effect.gen(function* () {
      const link = yield* save(PAGE_URL);
      bring("the link fetcher");
      yield* pass(3 * 24);
      const tries = cardOf(link)?.processingRev;
      expect(tries).toBeGreaterThan(2);
      expect(tries).toBeLessThan(7);
      yield* pass(4 * 24);
      expect(cardOf(link)).toMatchObject({
        metadataStatus: "failed",
        processingRev: tries,
      });
    })
  );

  it.live("a link with no page behind it isn't tried again", () =>
    Effect.gen(function* () {
      const link = yield* save("https://example.com/missing");
      yield* pass(24);
      expect(cardOf(link)).toMatchObject({
        metadata: { linkPreview: { error: { type: "http_error" } } },
        processingRev: 1,
      });
    })
  );
});

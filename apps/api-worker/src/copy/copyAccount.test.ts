import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { Env } from "../env";
import { convexDocument, convexValidator } from "../test/convexDocuments";
import { fakeD1, migratedGlobalDb, wakeVault } from "../test/storage";
import type { ConvexDocument } from "./codec";
import {
  CopyRefusedError,
  type CopyReport,
  type CopySource,
  copyAccount,
} from "./copyAccount";
import { copyTargets } from "./run";
import { COPY_SPECS } from "./tables";

// The whole copy, through the vault's own methods and the D1 statements the
// Worker runs (both on bun:sqlite), from a Convex stand-in that holds every
// copied table's documents.

const USER = "teak_owner";
const OTHER = "teak_other";

const userKeys = (table: string) => {
  const fields = convexValidator(table).fields ?? {};
  return {
    ...("userId" in fields ? { userId: USER } : {}),
    ...("teakUserId" in fields ? { teakUserId: USER } : {}),
  };
};

const polarDocuments = (): [string, ConvexDocument[]][] => [
  ["polar:customers", [{ id: "cus_1", userId: USER, metadata: { plan: 1 } }]],
  [
    "polar:subscriptions",
    [
      {
        id: "sub_active",
        customerId: "cus_1",
        createdAt: "2026-10-12T00:00:00.000Z",
        modifiedAt: "2026-10-13T00:00:00.000Z",
        amount: 500,
        currency: "usd",
        recurringInterval: "month",
        status: "active",
        currentPeriodStart: "2026-10-12T00:00:00.000Z",
        currentPeriodEnd: "2026-11-12T00:00:00.000Z",
        cancelAtPeriodEnd: false,
        startedAt: "2026-10-12T00:00:00.000Z",
        endedAt: null,
        productId: "prod_pro",
        priceId: "price_1",
        checkoutId: "chk_1",
        metadata: {},
        canceledAt: null,
        endsAt: "2026-11-12T00:00:00.000Z",
        seats: null,
        customFieldData: { referrer: "friend" },
      },
      {
        id: "sub_ended",
        customerId: "cus_1",
        createdAt: "2026-01-01T00:00:00.000Z",
        modifiedAt: null,
        amount: null,
        currency: null,
        recurringInterval: null,
        status: "canceled",
        currentPeriodStart: "2026-01-01T00:00:00.000Z",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: true,
        startedAt: null,
        endedAt: "2026-02-01T00:00:00.000Z",
        productId: "prod_pro",
        checkoutId: null,
        metadata: { source: "import" },
      },
    ],
  ],
  [
    "polar:products",
    [
      {
        id: "prod_pro",
        createdAt: "2026-01-01T00:00:00.000Z",
        modifiedAt: null,
        name: "Teak Pro",
        description: null,
        recurringInterval: "month",
        isRecurring: true,
        isArchived: false,
        organizationId: "org_1",
        metadata: {},
        prices: [
          {
            id: "price_1",
            createdAt: "2026-01-01T00:00:00.000Z",
            modifiedAt: null,
            isArchived: false,
            productId: "prod_pro",
            priceAmount: 500,
            priceCurrency: "usd",
          },
        ],
        medias: [],
      },
    ],
  ],
  [
    "apiKeys:apiKeys",
    [
      {
        _id: "k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r5",
        _creationTime: 1_764_000_000_000.5,
        hash: "a".repeat(64),
        lookupPrefix: "0a1b2c3d",
        keyPrefix: "teak",
        type: "secret",
        env: "live",
        ownerId: USER,
        name: "Default API key",
        scopes: ["full_access"],
        tags: [],
        status: "active",
        lastUsedAt: 1_764_000_100_000,
      },
      {
        _id: "k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r6",
        _creationTime: 1_764_000_000_001.5,
        hash: "b".repeat(64),
        lookupPrefix: "4e5f6a7b",
        keyPrefix: "teak",
        type: "secret",
        env: "live",
        ownerId: USER,
        name: "Old key",
        scopes: ["full_access"],
        tags: [],
        status: "revoked",
        revokedAt: 1_764_000_200_000,
      },
    ],
  ],
];

/** Every copied table's documents, in three variants each. */
const convexData = () =>
  new Map<string, ConvexDocument[]>([
    ...COPY_SPECS.filter((spec) => !spec.convex.includes(":")).map(
      (spec) =>
        [
          spec.convex,
          (["full", "other", "sparse"] as const).map((variant) =>
            convexDocument(spec.convex, variant, userKeys(spec.convex))
          ),
        ] as [string, ConvexDocument[]]
    ),
    ...polarDocuments(),
  ]);

/** Convex, as `accountCopy:readPage` answers: pages by an offset cursor. */
const fakeConvex = (data = convexData()) => {
  const reads: { numItems: number; table: string }[] = [];
  const source: CopySource = {
    readPage: (table, userId, cursor, numItems) => {
      reads.push({ table, numItems });
      const docs = userId === USER ? (data.get(table) ?? []) : [];
      const start = Number(cursor ?? 0);
      const end = start + numItems;
      return Promise.resolve({
        docs: structuredClone(docs.slice(start, end)),
        cursor: end < docs.length ? String(end) : null,
      });
    },
  };
  return { data, reads, source };
};

const setup = async () => {
  const vaultDb = new Database(":memory:");
  const vault = await wakeVault(vaultDb);
  const globalDb = migratedGlobalDb();
  const env = {
    GLOBAL_DB: fakeD1(globalDb),
    USER_VAULT: { getByName: () => vault },
  } as unknown as Env;
  return { globalDb, targets: copyTargets(env, USER), vaultDb };
};

const differing = (report: CopyReport) =>
  report.tables.filter((table) => !table.ok).map((table) => table.table);

const total = (report: CopyReport, key: "removed" | "written") =>
  report.tables.reduce((sum, table) => sum + table[key], 0);

describe("copyAccount", () => {
  test("copies every table, and each matches by count and digest", async () => {
    const { targets } = await setup();
    const { data, source } = fakeConvex();
    const report = await copyAccount({ source, targets, userId: USER });
    expect(differing(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.searchIndexes).toBeNull();
    for (const table of report.tables) {
      const expected = data.get(table.table)?.length;
      expect({ table: table.table, count: table.target.count }).toEqual({
        table: table.table,
        count: expected ?? -1,
      });
      expect(table.target).toEqual(table.source);
    }
    expect(total(report, "written")).toBe(
      [...data.values()].reduce((sum, docs) => sum + docs.length, 0)
    );
  });

  test("changes nothing when run again", async () => {
    const { targets, vaultDb } = await setup();
    const { source } = fakeConvex();
    const first = await copyAccount({ source, targets, userId: USER });
    const before = vaultDb.query("SELECT * FROM cards ORDER BY id").all();
    const again = await copyAccount({ source, targets, userId: USER });
    expect(again.ok).toBe(true);
    expect(total(again, "written")).toBe(0);
    expect(total(again, "removed")).toBe(0);
    expect(again.tables.map((t) => t.target)).toEqual(
      first.tables.map((t) => t.target)
    );
    expect(vaultDb.query("SELECT * FROM cards ORDER BY id").all()).toEqual(
      before
    );
  });

  test("follows Convex: a changed row is rewritten, a deleted one removed", async () => {
    const { targets, vaultDb } = await setup();
    const { data, source } = fakeConvex();
    await copyAccount({ source, targets, userId: USER });
    const cards = data.get("cards") ?? [];
    (cards[0] as { content: string }).content = "edited in Convex";
    data.set("cards", cards.slice(0, 2));
    data.set("users", (data.get("users") ?? []).slice(1));
    data.set("polar:subscriptions", []);

    const report = await copyAccount({ source, targets, userId: USER });
    const byTable = Object.fromEntries(report.tables.map((t) => [t.table, t]));
    expect(report.ok).toBe(true);
    expect([byTable.cards?.written, byTable.cards?.removed]).toEqual([1, 1]);
    expect(byTable.users?.removed).toBe(1);
    expect(byTable["polar:subscriptions"]?.removed).toBe(2);
    expect(
      vaultDb.query("SELECT content FROM cards ORDER BY id").all()
    ).toContainEqual({ content: "edited in Convex" });
  });

  test("leaves another user's rows in D1 alone", async () => {
    const { globalDb, targets } = await setup();
    const otherVault = await wakeVault(new Database(":memory:"));
    const otherTargets = copyTargets(
      {
        GLOBAL_DB: fakeD1(globalDb),
        USER_VAULT: { getByName: () => otherVault },
      } as unknown as Env,
      OTHER
    );
    const otherData = new Map(
      [...convexData()].map(([table, docs]) => [
        table,
        docs.map((doc) =>
          JSON.parse(
            JSON.stringify(doc)
              .replaceAll(USER, OTHER)
              .replaceAll('"cus_1"', '"cus_2"')
              .replace(/"(_id|id)":"([^"]+)"/g, '"$1":"other_$2"')
          )
        ),
      ])
    );
    const { source: otherSource } = fakeConvex(otherData);
    await copyAccount({
      source: {
        readPage: (t, _u, c, n) => otherSource.readPage(t, USER, c, n),
      },
      targets: otherTargets,
      userId: OTHER,
    });
    const counted = () =>
      globalDb
        .query("SELECT count(*) AS n FROM users WHERE teak_user_id = ?")
        .get(OTHER);

    // Polar's catalog isn't anyone's: every copy reads all of it.
    const { source } = fakeConvex(
      new Map([["polar:products", otherData.get("polar:products") ?? []]])
    );
    const report = await copyAccount({ source, targets, userId: USER });
    expect(report.ok).toBe(true);
    expect(total(report, "removed")).toBe(0);
    expect(counted()).toEqual({ n: 3 });
  });

  test("reports a row it can't store, and copies the rest", async () => {
    const { targets } = await setup();
    const { data, source } = fakeConvex();
    const [card] = data.get("cards") ?? [];
    data
      .get("cards")
      ?.push(
        { ...card, _id: "card_new_field", fieldFromTomorrow: 1 },
        { ...card, _id: "card_nan", savedAt: { $float: "AAAAAAAA+H8=" } }
      );
    const report = await copyAccount({ source, targets, userId: USER });
    const cards = report.tables.find((t) => t.table === "cards");
    expect(report.ok).toBe(false);
    expect(differing(report)).toEqual(["cards"]);
    expect(cards?.failed).toEqual([
      { id: "card_new_field", error: "no column for fieldFromTomorrow" },
      {
        id: "card_nan",
        error: 'savedAt: can\'t store {"$float":"AAAAAAAA+H8="}',
      },
    ]);
    expect([cards?.source.count, cards?.target.count]).toEqual([5, 3]);
  });

  test("asks again at half the page size when Convex can't answer a page", async () => {
    const { targets } = await setup();
    const { reads, source } = fakeConvex();
    const flaky: CopySource = {
      readPage: (table, userId, cursor, numItems) =>
        table === "cards" && numItems > 10
          ? Promise.reject(new Error("Too many bytes read"))
          : source.readPage(table, userId, cursor, numItems),
    };
    const report = await copyAccount({ source: flaky, targets, userId: USER });
    expect(report.ok).toBe(true);
    expect(reads.filter((read) => read.table === "cards")).toEqual([
      { table: "cards", numItems: 6 },
    ]);
  });

  test("stops at once when Convex refuses the read", async () => {
    const { targets } = await setup();
    let reads = 0;
    const refusing: CopySource = {
      readPage: () => {
        reads += 1;
        return Promise.reject(new CopyRefusedError("refused (401)"));
      },
    };
    await expect(
      copyAccount({ source: refusing, targets, userId: USER })
    ).rejects.toThrow("refused (401)");
    expect(reads).toBe(1);
  });

  test("makes the copied text searchable", async () => {
    const { targets, vaultDb } = await setup();
    const { data, source } = fakeConvex();
    const [document] = data.get("cardSearchDocuments") ?? [];
    data.set("cardSearchDocuments", [
      { ...document, searchableText: "Notes on sourdough starters" },
    ]);
    await copyAccount({ source, targets, userId: USER });
    const found = vaultDb
      .query(
        "SELECT d.id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH 'sourdough'"
      )
      .all();
    expect(found).toEqual([{ id: document?._id }]);
  });
});

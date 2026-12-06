import { afterAll, beforeEach, expect, test } from "bun:test";
import { matchPublicApiOperation } from "@teak/shared/publicApiContract";

process.env.VITE_PUBLIC_API_URL ??= "https://api.fixture.example/api";
const apiBase = process.env.VITE_PUBLIC_API_URL.replace(/\/+$/, "");
const appApiPrefix = `${apiBase}/app/`;

type Answer = (args: Record<string, unknown>) => Promise<unknown>;
const answers = new Map<string, Answer>();
const tokens: (string | null)[] = [];
// The app API is the only network this may reach.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  // A `/v1` read answers under its operation ID, its args its query.
  const v1 = url.startsWith(`${apiBase}/v1`)
    ? matchPublicApiOperation(
        init?.method ?? "GET",
        new URL(url).pathname.slice(new URL(apiBase).pathname.length)
      )
    : null;
  if (!(v1 || url.startsWith(appApiPrefix))) {
    throw new Error(`Must not reach ${url}`);
  }
  // "/app/card/vaultSetup/getVaultSetup" → "card/vaultSetup:getVaultSetup"
  const route = url.slice(appApiPrefix.length);
  const cut = route.lastIndexOf("/");
  const path = v1
    ? v1.operationId
    : `${route.slice(0, cut)}:${route.slice(cut + 1)}`;
  const args = v1
    ? Object.fromEntries(new URL(url).searchParams)
    : (JSON.parse(String(init?.body)) as Record<string, unknown>);
  tokens.push(new Headers(init?.headers).get("authorization"));
  const answer = answers.get(path);
  try {
    return Response.json(answer ? await answer(args) : null);
  } catch (error) {
    return Response.json(
      { code: "INTERNAL", error: (error as Error).message },
      { status: 500 }
    );
  }
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const { fetchFirstLoadSeeds: fetchSeeds } = await import("../firstLoadSeeds");

interface Seed {
  args: Record<string, unknown>;
  name: string;
  value: unknown;
}

/** The queries the seeds carry, as the browser's cache will get them. */
const fetchFirstLoadSeeds = async (...request: Parameters<typeof fetchSeeds>) =>
  (
    JSON.parse(await fetchSeeds(...request)) as {
      queries: { queryKey: unknown[]; state: { data: unknown } }[];
    }
  ).queries.map(
    ({ queryKey, state }): Seed => ({
      name: queryKey[1] as string,
      args: queryKey[2] as Record<string, unknown>,
      value: state.data,
    })
  );

const never = () => new Promise<never>(() => undefined);
const names = (seeds: Seed[]) => seeds.map(({ name }) => name);

beforeEach(() => {
  answers.clear();
  tokens.length = 0;
});

test("fetches the page's first queries with the visitor's token", async () => {
  answers.set("getMe", async () => ({ data: { id: "teak_A" } }));
  const seeds = await fetchFirstLoadSeeds("https://app.example/tags", "tok");

  expect(names(seeds).sort()).toEqual([
    "folders:listFolders",
    "getMe",
    "tags:listTagSummary",
  ]);
  expect(seeds.find(({ name }) => name === "getMe")?.value).toEqual({
    data: { id: "teak_A" },
  });
  expect(new Set(tokens)).toEqual(new Set(["Bearer tok"]));
});

test("leaves out queries that fail or miss the time budget", async () => {
  answers.set("getMe", () => Promise.reject(new Error("down")));
  answers.set("tags:listTagSummary", never);
  const started = Date.now();
  const seeds = await fetchFirstLoadSeeds("https://app.example/tags", "t", 50);

  expect(Date.now() - started).toBeLessThan(1000);
  expect(names(seeds).sort()).toEqual(["folders:listFolders"]);
});

test("fetches a manual folder's first page once the folders name its kind", async () => {
  answers.set("folders:listFolders", async () => [
    { _id: "manual123", kind: "manual" },
  ]);
  const seeds = await fetchFirstLoadSeeds(
    "https://app.example/f/manual123",
    "t"
  );
  const cards = seeds.find(({ name }) => name === "cards:searchCardsPaginated");
  expect(cards?.args).toMatchObject({ folderId: "manual123" });
});

test("skips a smart folder's cards, which depend on its saved search", async () => {
  answers.set("folders:listFolders", async () => [
    { _id: "smart123", kind: "smart" },
  ]);
  const seeds = await fetchFirstLoadSeeds(
    "https://app.example/f/smart123",
    "t"
  );
  expect(names(seeds)).not.toContain("cards:searchCardsPaginated");
  expect(names(seeds)).toContain("folders:getFolder");
});

test("leaves a date filter's cards to the browser, whose time zone sets the range", async () => {
  const seeds = await fetchFirstLoadSeeds(
    "https://app.example/?date=this%20week",
    "t"
  );
  expect(names(seeds)).not.toContain("cards:searchCardsPaginated");
  expect(names(seeds)).toContain("getMe");
});

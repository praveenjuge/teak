import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import {
  clientFor,
  createAccount,
  expectVault,
  gotoApp,
  onScreenText,
} from "../helpers/app";
import { runCli } from "../helpers/cli";
import { connectMcp } from "../helpers/mcp";
import { expect } from "../helpers/test";

effectTest(
  "organize a library across the web, API, CLI and MCP",
  {
    timeout: 300_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const account = yield* createAccount({ browser, screen }, "organize");
      const apiKey = account.apiKey ?? "";
      const api = clientFor(apiKey);
      const marker = `org${Date.now().toString(36)}`;
      const first = `${marker} first note`;
      const second = `${marker} second note`;
      const firstCard = yield* Effect.promise(() =>
        api.cards.create({
          content: first,
          tags: ["inspo"],
        })
      );
      const secondCard = yield* Effect.promise(() =>
        api.cards.create({
          content: second,
          tags: ["elsewhere"],
        })
      );

      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() =>
        screen.getByRole("button", "New folder").first().click()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").fill("Organize")
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").press("Enter")
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Organize")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(first, { exact: false })).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() =>
        screen.getByText(first, { exact: false }).secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByText(second, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("2 cards selected", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Add to folder…").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("option", "Organize", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Added 2 cards to Organize", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );

      const folder = (yield* Effect.promise(() =>
        api.folders.list()
      )).items.find((item) => item.name === "Organize");
      expect(folder, "the folder made on the web").toBeDefined();
      const folderId = folder?.id ?? "";
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.promise(() => api.folders.get(folderId)).pipe(
                  Effect.map((value) => value.cardCount)
                )
              ),
            {
              timeout: 30_000,
            }
          )
          .toBe(2)
      );
      const shown = yield* runCli(["folders", "get", "organize"], apiKey);
      expect(shown.trim().split(/\s+/)).toEqual([folderId, "2", "Organize"]);
      const mcp = yield* connectMcp(apiKey);
      yield* Effect.gen(function* () {
        const fromMcp: any = yield* Effect.promise(() =>
          mcp.callTool({
            name: "teak_v1_get_folder",
            arguments: { folderId },
          })
        );
        expect(fromMcp.structuredContent).toMatchObject({
          id: folderId,
          name: "Organize",
          cardCount: 2,
        });

        yield* Effect.promise(() => screen.getByRole("link", "Tags").click());
        yield* Effect.promise(() =>
          screen.getByRole("button", "More for inspo").click({
            timeout: 60_000,
          })
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Rename…").click()
        );
        const rename = screen.getByRole("dialog", "Rename tag");
        yield* Effect.promise(() =>
          rename.getByLabel("New name").fill("inspiration")
        );
        yield* Effect.promise(() =>
          rename.getByRole("button", "Rename").click()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Renamed “inspo” to “inspiration”", {
              exact: false,
            })
          ).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() => api.cards.get(firstCard.cardId)).pipe(
                    Effect.map((value) => value.tags)
                  )
                ),
              {
                timeout: 30_000,
              }
            )
            .toEqual(["inspiration"])
        );

        yield* gotoApp(browser, "/?q=tag%3Ainspiration");
        yield* Effect.promise(() =>
          expect(screen.getByText(first, { exact: false }).first()).toBeVisible(
            {
              timeout: 30_000,
            }
          )
        );
        yield* Effect.promise(() =>
          screen.getByRole("button", /^View/).click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Save as smart folder…").click()
        );
        const save = screen.getByRole("dialog", "Save as smart folder");
        yield* Effect.promise(() =>
          save.getByLabel("Name").fill("Inspiration")
        );
        yield* Effect.promise(() =>
          save.getByRole("button", "Save smart folder").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("link", "Inspiration").click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByPlaceholder("Search Inspiration")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(onScreenText(screen, first)).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() =>
          expect(onScreenText(screen, second)).not.toBeVisible()
        );
        const later = `${marker} saved later`;
        yield* runCli(["add", later, "--tags", "inspiration"], apiKey);
        yield* Effect.promise(() =>
          expect(onScreenText(screen, later)).toBeVisible({ timeout: 30_000 })
        );
        const smart = (yield* Effect.promise(() =>
          api.folders.list()
        )).items.find((item) => item.name === "Inspiration");
        expect(smart?.kind).toBe("smart");
        const inSmart = yield* Effect.promise(() =>
          api.cards.list({
            folder: smart?.id ?? "",
            include: "content",
          })
        );
        expect(inSmart.items.map((card) => card.content).sort()).toEqual(
          [first, later].sort()
        );

        yield* Effect.promise(() =>
          api.cards.setArchived(firstCard.cardId, true)
        );
        yield* Effect.promise(() =>
          screen.getByRole("link", "Organize").click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByText("1 card", { visible: true })).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(onScreenText(screen, first)).toHaveCount(0)
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() => api.folders.get(folderId)).pipe(
                    Effect.map((value) => value.cardCount)
                  )
                ),
              {
                timeout: 30_000,
              }
            )
            .toBe(1)
        );
        const listed: any = yield* Effect.promise(() =>
          mcp.callTool({
            name: "teak_v1_list_cards",
            arguments: { folder: folderId },
          })
        );
        expect(
          listed.structuredContent.items.map(
            (card: { content: string }) => card.content
          )
        ).toEqual([second]);
        const archived: any = yield* Effect.promise(() =>
          mcp.callTool({
            name: "teak_v1_list_cards",
            arguments: { folder: folderId, archived: "only" },
          })
        );
        expect(
          archived.structuredContent.items.map(
            (card: { content: string }) => card.content
          )
        ).toEqual([first]);
        yield* Effect.promise(() =>
          screen.getByRole("link", "Archive").click()
        );
        yield* Effect.promise(() =>
          expect(onScreenText(screen, first)).toBeVisible({ timeout: 30_000 })
        );

        const used = (yield* Effect.promise(() => api.me())).cardCount;
        yield* Effect.promise(() => api.cards.delete(secondCard.cardId));
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() => api.folders.get(folderId)).pipe(
                    Effect.map((value) => value.cardCount)
                  )
                ),
              {
                timeout: 30_000,
              }
            )
            .toBe(0)
        );
        expect((yield* Effect.promise(() => api.me())).cardCount).toBe(
          used - 1
        );
        yield* Effect.promise(() => api.cards.restore(secondCard.cardId));
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() => api.folders.get(folderId)).pipe(
                    Effect.map((value) => value.cardCount)
                  )
                ),
              {
                timeout: 30_000,
              }
            )
            .toBe(1)
        );
        expect((yield* Effect.promise(() => api.me())).cardCount).toBe(used);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Effect.promise(() => mcp.close());
          })
        )
      );
    })
);

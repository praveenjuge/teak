import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import type { PublicApiOperationId } from "@teak/api/contract";
import { Effect } from "effect";
import type { JwtClaims } from "../auth/jwksCache";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { readAnswer } from "../reads/serve";
import { SESSION_ID, USER_ID } from "./authKit";
import { type Scenario, TEAK_USER } from "./vaultScenario";

// Runs ported reads in a test vault the way the routes do: an app API
// query for a signed-in session (or no one), and a `/v1` GET for the vault's
// owner. Shared by the library, account and jobs tests.

export const session = (claims: JwtClaims = {}): SessionCaller => ({
  claims: { email: "reader@example.com", name: "Reader", ...claims },
  emailVerified: true,
  owner: { status: "ok", teakUserId: TEAK_USER },
  sessionId: SESSION_ID,
  workosUserId: USER_ID,
});

export const callApp = (
  world: Scenario,
  name: AppApiFunctionName,
  args: unknown = {},
  {
    caller = session(),
    env = {},
  }: { caller?: SessionCaller | null; env?: Partial<ReadEnv> & object } = {}
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* readAnswer(
        world.stores,
        { ...world.env, ...env },
        {
          kind: "app",
          name,
          body: JSON.stringify(args),
          requestUrl: "https://api.teakvault.com/app",
          session: caller,
        }
      );
      return {
        status: response.status,
        body: JSON.parse(response.body) as any,
      };
    })
  );

export const callV1 = (
  world: Scenario,
  operationId: PublicApiOperationId,
  params: Record<string, string> = {},
  url = "https://api.teakvault.com/v1",
  {
    caller = null,
    env = {},
  }: { caller?: SessionCaller | null; env?: Partial<ReadEnv> & object } = {}
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* readAnswer(
        world.stores,
        { ...world.env, ...env },
        {
          kind: "v1",
          operationId,
          params,
          session: caller,
          teakUserId: TEAK_USER,
          url,
        }
      );
      return {
        status: response.status,
        body: JSON.parse(response.body) as any,
      };
    })
  );

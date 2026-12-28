import type { PublicApiOperationId } from "@teak/api/contract";
import { decodeV1Request } from "@teak/api/requestCheck";
import { Effect } from "effect";
import type { JwtClaims } from "../auth/jwksCache";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { readAnswer } from "../reads/serve";
import { SESSION_ID, USER_ID } from "./authKit";
import { type Scenario, TEAK_USER } from "./vaultScenario";

// Runs a `/v1` GET in a test vault the way the route does, for the vault's
// owner: an API key's call, or a Teak app's with a session.

export const session = (claims: JwtClaims = {}): SessionCaller => ({
  claims: { email: "reader@example.com", name: "Reader", ...claims },
  emailVerified: true,
  owner: { status: "ok", teakUserId: TEAK_USER },
  sessionId: SESSION_ID,
  workosUserId: USER_ID,
});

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
  Effect.gen(function* () {
    const decoded = decodeV1Request(operationId, {
      body: "",
      params,
      query: new URL(url).searchParams,
    });
    if ("refusal" in decoded) {
      return { status: 400, body: decoded.refusal as any };
    }
    const response = yield* readAnswer(
      world.stores,
      { ...world.env, ...env },
      {
        kind: "v1",
        input: decoded.input,
        params,
        operationId,
        session: caller,
        teakUserId: TEAK_USER,
        url,
      }
    );
    return {
      status: response.status,
      body: JSON.parse(response.body) as any,
    };
  });

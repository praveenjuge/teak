import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { setUpNewAccount } from "../account/signup";
import * as globalSchema from "../global/schema";
import { USER_ID } from "../test/authKit";
import { selectRows, testGlobal } from "../test/storage";
import { type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { vaultSetupStartedAt } from "../vault/setup";
import { vaultWrite } from "../writes/run";
import { bootstrapUser, type NewAccount } from "./bootstrap";

// Sign-in's bootstrap on D1: a WorkOS user is linked to its owner, or gets a
// new one whose vault is set up, as `workosBootstrap.ts` answers.

let world: Scenario;
let created: NewAccount[];

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      created = [];
    })
  )
);

const db = () => testGlobal(world.d1);

const claims = (extra: Record<string, unknown> = {}) => ({
  sub: USER_ID,
  sid: "session_01TEAKAPITEST",
  email: "New.Person@Example.org",
  email_verified: true,
  name: "New Person",
  ...extra,
});

const bootstrap = (
  token: Record<string, unknown> | null,
  { signupsPaused = false, signup = {} } = {}
) =>
  bootstrapUser(db(), token, signup, {
    now: Date.now(),
    signupsPaused,
    setUpNewAccount: (account) =>
      Effect.sync(() => {
        created.push(account);
      }),
  });

describe("bootstrapUser", () => {
  it.live("makes a new owner and sets up its vault once", () =>
    Effect.gen(function* () {
      const first = yield* bootstrap(claims(), {
        signup: { platform: "web", authMethod: "GoogleOAuth" },
      });
      expect(first.status).toBe("ok");
      const [row] = yield* selectRows(db(), globalSchema.users);
      expect(row).toMatchObject({
        teakUserId: (first as { teakUserId: string }).teakUserId,
        email: "new.person@example.org",
        emailVerified: true,
        identityOrigin: "workos",
        workosUserId: USER_ID,
        name: "New Person",
      });
      expect(row?.teakUserId).toBe(`teak_${row?.id}`);
      expect(created).toEqual([
        {
          teakUserId: row?.teakUserId ?? "",
          email: "new.person@example.org",
          method: "google",
          platform: "web",
        },
      ]);
      const again = yield* bootstrap(claims({ name: "Renamed" }));
      expect(again).toEqual(first);
      expect(created).toHaveLength(1);
      const [renamed] = yield* selectRows(db(), globalSchema.users);
      expect(renamed?.name).toBe("Renamed");
    })
  );

  it.live("answers each refusal with its status", () =>
    Effect.gen(function* () {
      expect(yield* bootstrap(null)).toEqual({
        status: "quarantined",
        reason: "invalid_session",
      });
      expect(yield* bootstrap(claims({ email_verified: false }))).toEqual({
        status: "verify_email",
      });
      expect(yield* bootstrap(claims({ email: "not-an-address" }))).toEqual({
        status: "quarantined",
        reason: "invalid_profile",
      });
      expect(yield* bootstrap(claims(), { signupsPaused: true })).toEqual({
        status: "frozen",
      });
      yield* world.put("users", [
        userDoc({ workosUserId: USER_ID, workosDeletedAt: 1 }),
      ]);
      expect(yield* bootstrap(claims())).toEqual({
        status: "quarantined",
        reason: "workos_deleted_user",
      });
    })
  );

  it.live(
    "a new vault records its setup, sign-up event and onboarding cards",
    () =>
      Effect.gen(function* () {
        yield* vaultWrite(
          world.writeStores,
          {
            env: world.env,
            global: world.stores.global,
            now: Date.now(),
            teakUserId: "teak_new",
          },
          (ctx) =>
            setUpNewAccount(ctx, {
              teakUserId: "teak_new",
              email: "e2e-person@example.org",
              platform: "web",
            })
        );
        expect(yield* vaultSetupStartedAt(world.stores.vault)).toBeNumber();
        const outbox = documents(world, vault.workflowDispatches);
        expect(outbox.map((row) => row.kind)).toEqual([
          "analyticsEvent",
          "addOnboardingCards",
        ]);
        expect(outbox[0]?.params).toMatchObject({
          event: "user_signed_up",
          distinctId: "teak_new",
          set: { is_internal: true, plan: "free", signup_platform: "web" },
        });
      })
  );
});

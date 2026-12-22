import type { V1Result } from "@teak/api/operations";
import { Effect, type Scope, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { accountServices, personServices } from "./accountServices";
import { renewAppSession } from "./appApi";
import { v1Mutation } from "./appQueries";
import { dataOf } from "./appStore/store";
import {
  type AppServices,
  queryAtom,
  StoreService,
  writer,
} from "./appStore/ui";
import { readAuthMethod } from "./auth-method";
import { keepLibrarySnapshot } from "./librarySnapshot";
import { identifyPostHogUser } from "./posthog-client";
import { accountQueries } from "./queries/account";
import { after, resource } from "./scoped";
import { sessionAtom } from "./sessionAtom";

/**
 * Who may see the vault. The server has already opened the session; this
 * waits for the backend to agree, makes a new person's account, and closes
 * the page when the session ends or turns into someone else's.
 */
export type AuthGate =
  | { readonly state: "loading" }
  | { readonly profileId: string; readonly state: "open" }
  /** The session couldn't be checked; `retry` asks for a new token. */
  | { readonly retry: "renew" | "reload"; readonly state: "unavailable" }
  | { readonly state: "signInAgain" }
  | { readonly state: "sessionChanged" }
  | { readonly state: "blocked"; readonly why: Blocked };

type Bootstrap = V1Result<"bootstrapAccount">;
export type Blocked = Exclude<Bootstrap["status"], "ok">;

const SESSION_CHECK_TIMEOUT_MS = 30_000;

const meAtom = queryAtom(accountQueries.me());

/** The account the backend answered for the session with this identity. */
const bootstrapAtom = Atom.make<{
  readonly identity: string;
  readonly result: Bootstrap;
} | null>(null);
const bootstrapFailedAtom = Atom.make(false);
const timedOutAtom = Atom.make(false);

/** What the page has seen of the session, from its first identity on. */
const seenAtom = Atom.readable((get) => {
  const { phase, sessionId, userId } = get(sessionAtom);
  const self = get.self<{
    readonly established: string | null;
    readonly owner: { readonly identity: string; readonly id: string } | null;
  }>();
  const before =
    self._tag === "Some" ? self.value : { established: null, owner: null };
  const identity = userId ? `${userId}:${sessionId ?? ""}` : null;
  const established = before.established ?? identity;
  const changed = identity !== null && established !== identity;
  const current = identity !== null && !changed;
  const signedIn = current && phase === "ready";
  const awaitingToken = current && phase === "checking";
  const profile = signedIn || awaitingToken ? dataOf(get(meAtom)) : undefined;
  const bootstrap = get(bootstrapAtom);
  const mine = bootstrap?.identity === identity ? bootstrap.result : null;

  let owner = before.owner?.identity === identity ? before.owner : null;
  if (identity && owner === null) {
    if (mine?.status === "ok") {
      owner = { identity, id: mine.teakUserId };
    } else if (profile) {
      owner = { identity, id: profile.id };
    }
  }
  return {
    awaitingToken,
    bootstrap: mine,
    changed,
    established,
    identity,
    needsBootstrap: signedIn && profile === null && owner === null,
    // A profile that is already here opens the vault before the token does.
    openEarly: awaitingToken && Boolean(profile),
    owner,
    phase,
    profile,
    signedIn,
  };
});

export const authGateAtom = Atom.make((get): AuthGate => {
  const seen = get(seenAtom);
  const { bootstrap, openEarly, owner, phase, profile } = seen;
  const tokenFailed = get(sessionAtom).failed && phase !== "ready";
  if (get(bootstrapFailedAtom) || tokenFailed) {
    return { retry: "renew", state: "unavailable" };
  }
  if (get(timedOutAtom)) {
    return { retry: "reload", state: "unavailable" };
  }
  if ((phase === "checking" && !openEarly) || seen.changed) {
    return { state: "loading" };
  }
  if (!(openEarly || seen.signedIn)) {
    return { state: "signInAgain" };
  }
  if (profile === undefined) {
    return { state: "loading" };
  }
  if (owner !== null && profile?.id !== owner.id) {
    return { state: "sessionChanged" };
  }
  if (profile) {
    return { profileId: profile.id, state: "open" };
  }
  return bootstrap && bootstrap.status !== "ok"
    ? { state: "blocked", why: bootstrap.status }
    : { state: "loading" };
});

const bootstrapFor = Effect.fnUntraced(function* (identity: string) {
  const send = yield* writer(v1Mutation("bootstrapAccount"));
  const authMethod = readAuthMethod(document.cookie);
  yield* send({
    body: { platform: "web", ...(authMethod ? { authMethod } : {}) },
  }).pipe(
    Effect.matchEffect({
      onFailure: () => Atom.set(bootstrapFailedAtom, true),
      onSuccess: (result) =>
        Effect.andThen(
          Atom.set(bootstrapAtom, { identity, result }),
          Atom.set(bootstrapFailedAtom, false)
        ),
    })
  );
});

const bootstrapAgain = Effect.flatMap(
  Atom.get(seenAtom),
  ({ identity, needsBootstrap }) =>
    needsBootstrap && identity ? bootstrapFor(identity) : Effect.void
);

/** What "Try again" does on the screens that offer it. */
export const retryAuth = Effect.flatMap(Atom.get(authGateAtom), (gate) => {
  if (gate.state === "blocked") {
    return bootstrapAgain;
  }
  if (gate.state === "unavailable" && gate.retry === "renew") {
    return renewAppSession.pipe(
      Effect.andThen(Atom.set(bootstrapFailedAtom, false)),
      Effect.andThen(bootstrapAgain)
    );
  }
  return Effect.sync(() => window.location.reload());
});

/** Runs `make` for the Atom's value, over again in a new Scope as it changes. */
export const during = <A>(
  atom: Atom.Atom<A>,
  make: (value: A) => Effect.Effect<unknown, never, AppServices | Scope.Scope>
) =>
  Atom.toStream(atom).pipe(
    Stream.changes,
    Stream.switchMap((value) =>
      Stream.fromEffectDrain(
        Effect.scoped(Effect.andThen(make(value), Effect.never))
      )
    ),
    Stream.runDrain,
    Effect.forkScoped
  );

const waitingAtom = Atom.make((get) => {
  const { bootstrap, needsBootstrap, openEarly, phase, profile, signedIn } =
    get(seenAtom);
  const blocked = bootstrap !== null && bootstrap.status !== "ok";
  // A vault opened early is already in use, so a slow session check must not
  // tear it down; a rejected session still closes it.
  return (
    (phase === "checking" && !openEarly) ||
    (signedIn && (profile === undefined || (needsBootstrap && !blocked)))
  );
});

const openAtom = Atom.map(authGateAtom, (gate) =>
  gate.state === "open" ? gate.profileId : null
);

/** Runs behind every signed-in page, for the person the server signed in. */
export const runAuthGate = (userId: string) =>
  Effect.all(
    [
      during(waitingAtom, (waiting) =>
        Effect.flatMap(Effect.context<AppServices>(), (services) => {
          const say = (timedOut: boolean) =>
            Effect.runSyncWith(services)(Atom.set(timedOutAtom, timedOut));
          return waiting
            ? after(SESSION_CHECK_TIMEOUT_MS, () => say(true))
            : Effect.sync(() => say(false));
        })
      ),
      // Someone else signed in on this device: start over as them.
      during(
        Atom.map(seenAtom, ({ changed }) => changed),
        (changed) =>
          changed ? Effect.sync(() => window.location.reload()) : Effect.void
      ),
      during(
        Atom.map(seenAtom, ({ identity, needsBootstrap }) =>
          needsBootstrap ? identity : null
        ),
        (identity) => (identity ? bootstrapFor(identity) : Effect.void)
      ),
      during(
        Atom.map(seenAtom, ({ owner, profile, signedIn }) =>
          signedIn && profile && profile.id === owner?.id ? owner.id : null
        ),
        (owner) =>
          Effect.flatMap(StoreService, (store) =>
            resource(() =>
              owner ? keepLibrarySnapshot(store, owner) : undefined
            )
          )
      ),
      during(openAtom, (open) =>
        open
          ? Effect.andThen(accountServices, personServices(userId))
          : Effect.void
      ),
      during(
        Atom.make((get) => {
          const id = get(openAtom);
          return id === null
            ? null
            : JSON.stringify([id, get(seenAtom).profile?.email]);
        }),
        (person) =>
          Effect.sync(() => {
            if (person) {
              const [id, email] = JSON.parse(person) as [string, string | null];
              identifyPostHogUser(id, email ?? undefined);
            }
          })
      ),
    ],
    { discard: true }
  );

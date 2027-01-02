import { DurableObject } from "cloudflare:workers";
import { Cause, Clock, Effect, ManagedRuntime, Result } from "effect";
import type { InboundAnswer } from "../../email/ingest";
import { type InboundCall, serveInboundInVault } from "../../email/serve";
import type { WorkflowRpcGuard } from "../../protocol";
import { inVaultTrace } from "../../services/clientTraces";
import { sampleRun } from "../../services/tracing";
import { Vaults } from "../../services/vaults";
import {
  takeIsolateStart,
  type VaultStart,
  vaultStartHeader,
} from "../../startup/isolate";
import { CardProcessingVault } from "../../workflows/cardProcessing/vault/rpc";
import { ExportVault } from "../../workflows/export/vault/rpc";
import { ImportVault } from "../../workflows/import/vault/rpc";
import { setUpNewAccount } from "../account/signup";
import type { NewAccount } from "../auth/bootstrap";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { completeRun } from "../background/dispatch";
import type { VaultWork } from "../writes/run";
import { isGlobalDatabaseFailed } from "../writes/run";
import "../background/kinds";
import { SYNC_CALLER_HEADER, SYNC_PATH } from "@teak/api/sync";
import { syncCallerOf, VaultSync } from "../../sync/vaultSync";
import { type VaultCall, vaultCallWrite } from "../background/vaultCall";
import type { PolarAccountEvent } from "../billing/polar";
import type { SeedResult } from "../devSeed/cards";
import { type DevSeedInput, devSeed, isLocalDevWorker } from "../devSeed/packs";
import type { Env } from "../env";
import type { ReadResponse } from "../reads/appApi";
import { type ReadCall, readAnswer } from "../reads/serve";
import {
  type FinishedUpload,
  finishPendingUpload,
} from "../uploads/finishUpload";
import { queueBackendEvent } from "../writes/outbox";
import { metered, spendApiRequest } from "../writes/requestLimit";
import { vaultWrite, type WriteStores } from "../writes/run";
import { type WriteCall, writeAnswer } from "../writes/serve";
import type {
  BackupSummary,
  EmbeddingReconcile,
  LedgerRow,
  RestoreSummary,
} from "./backup";
import { BackupBucketFailed } from "./backupBucket";
import {
  acceptLive,
  answerLivePings,
  closeLiveSockets,
  liveMessage,
} from "./live";
import {
  handedSession,
  isSignedOut,
  noteSignOut,
  signedInOnly,
  signOutOf,
  socketsEndedBy,
} from "./liveSessions";
import {
  type DrillStep,
  practiseRestore,
  type VaultRows,
} from "./restoreDrill";
import * as vault from "./vaultPrograms";
import {
  VaultEnv,
  type VaultServices,
  VaultStorage,
  VaultStorageFailed,
  vaultLayer,
} from "./vaultStorage";

export { VAULT_MIGRATIONS } from "./vaultMigrations";

export { SEARCH_INDEXES } from "./vaultPrograms";

/**
 * Rejects as the vault always has for its RPC callers: a storage or bucket
 * call's own error, not the tagged error wrapping it.
 */
const asThrown = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is Extract<E, VaultStorageFailed | BackupBucketFailed> =>
        error instanceof VaultStorageFailed ||
        error instanceof BackupBucketFailed,
      (failed) => Effect.die(failed.cause)
    )
  );

const operationOf = (call: ReadCall | WriteCall): string =>
  call.kind === "v1" ? call.operationId : call.kind;

export class UserVault extends DurableObject<Env> {
  private readonly runtime: ManagedRuntime.ManagedRuntime<VaultServices, never>;

  private readonly sync: VaultSync<VaultServices>;

  /** What this vault's first caller waited for, until an answer says so. */
  private started: VaultStart | null = takeIsolateStart()
    ? "isolate"
    : "object";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.runtime = ManagedRuntime.make(vaultLayer(ctx, env));
    answerLivePings(ctx);
    this.sync = new VaultSync<VaultServices>({
      apply: (call) =>
        this.traced(
          "UserVault.syncWrite",
          call,
          undefined,
          vault.asOwner(
            call.teakUserId,
            this.withStores((stores, env) => writeAnswer(stores, env, call))
          )
        ).pipe(asThrown, Effect.orDie),
      fork: (effect) => this.runtime.runFork(effect.pipe(sampleRun())),
    });
    // A migration that throws resets the object, so the next call retries it.
    void ctx.blockConcurrencyWhile(() => this.run(vault.wake()));
  }

  override fetch(request: Request): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (new URL(request.url).pathname.endsWith(SYNC_PATH)) {
      const caller = syncCallerOf(request.headers.get(SYNC_CALLER_HEADER));
      if (!caller) {
        return new Response("Missing sync caller", { status: 400 });
      }
      return this.runSync(
        Effect.gen({ self: this }, function* () {
          const { vault: db } = (yield* VaultStorage).stores();
          return caller.session && (yield* isSignedOut(db, caller.session))
            ? new Response("Signed out", { status: 403 })
            : this.sync.accept(caller);
        })
      );
    }
    return this.runSync(
      Effect.gen({ self: this }, function* () {
        const { vault: db } = (yield* VaultStorage).stores();
        const session = handedSession(request.headers);
        if (session && (yield* isSignedOut(db, session))) {
          return new Response("Signed out", { status: 403 });
        }
        return yield* acceptLive(this.ctx, {
          session: session?.id ?? null,
          url: request.url,
        });
      })
    );
  }

  override webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer
  ): void {
    Effect.runSync(liveMessage(ws, message));
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    Result.try(() => ws.close(code === 1005 ? 1000 : code, "Closed"));
  }

  private run<A, E>(effect: Effect.Effect<A, E, VaultServices>): Promise<A> {
    return this.runtime.runPromise(asThrown(effect).pipe(sampleRun()));
  }

  /** Runs a vault program that never waits, for a synchronous RPC method. */
  private runSync<A, E>(effect: Effect.Effect<A, E, VaultServices>): A {
    return this.runtime.runSync(asThrown(effect).pipe(sampleRun()));
  }

  /** `answer`, marked when its caller waited for this vault to start. */
  private readonly marked = (answer: ReadResponse): ReadResponse => {
    const { started } = this;
    if (!started) {
      return answer;
    }
    this.started = null;
    return {
      ...answer,
      headers: [...answer.headers, vaultStartHeader(started)],
    };
  };

  private traced<A, E, R>(
    name: string,
    call: ReadCall | WriteCall,
    trace: string | undefined,
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R> {
    return effect.pipe(
      Effect.withSpan(name, {
        attributes: {
          "teak.call": call.kind,
          "teak.operation": operationOf(call),
        },
      }),
      inVaultTrace(trace, this.env, (promise) => this.ctx.waitUntil(promise))
    );
  }

  serveRead(call: ReadCall, trace?: string): Promise<ReadResponse> {
    return this.run(
      this.traced(
        "UserVault.serveRead",
        call,
        trace,
        Effect.gen({ self: this }, function* () {
          const storage = yield* VaultStorage;
          const env = yield* VaultEnv;
          const stores = storage.stores();
          if (call.kind === "v1" && call.chargeTo !== undefined) {
            yield* vault.rememberOwner(call.teakUserId);
          }
          return yield* signedInOnly(
            stores.vault,
            call,
            metered(
              stores,
              env,
              call,
              readAnswer(
                { global: stores.global, vault: stores.vault },
                env,
                call
              )
            )
          );
        })
      ).pipe(Effect.map(this.marked))
    );
  }

  serveWrite(call: WriteCall, trace?: string): Promise<ReadResponse> {
    return this.run(
      this.traced(
        "UserVault.serveWrite",
        call,
        trace,
        vault.asOwner(
          call.teakUserId,
          this.withStores((stores, env) =>
            signedInOnly(
              stores.vault,
              call,
              metered(stores, env, call, writeAnswer(stores, env, call))
            )
          )
        )
      ).pipe(
        Effect.tap((answer) => this.endAccess(call, answer)),
        Effect.map(this.marked)
      )
    );
  }

  /** The account's plan changed in D1: what the vault kept of it is old. */
  accountPlanChanged(teakUserId: string): Promise<void> {
    return this.run(
      Effect.gen(function* () {
        yield* vault.rememberOwner(teakUserId);
        yield* vault.refreshAccount(teakUserId);
      })
    );
  }

  /**
   * Signing a device out, or revoking a key or connected app, ends its open
   * sockets, whose credential was only checked when they opened.
   */
  private endAccess(call: WriteCall, answer: ReadResponse) {
    return Effect.gen({ self: this }, function* () {
      const ends = answer.status < 300 ? socketsEndedBy(call) : null;
      if (!ends) {
        return;
      }
      const signedOut = call.kind === "v1" ? signOutOf(call) : null;
      if (signedOut) {
        const { vault: db } = (yield* VaultStorage).stores();
        yield* noteSignOut(db, signedOut);
      }
      yield* closeLiveSockets(this.ctx, ends);
      yield* this.sync.endSockets(ends);
    });
  }

  recordAccountEvent(event: PolarAccountEvent): Promise<void> {
    return this.run(
      Effect.gen({ self: this }, function* () {
        yield* vault.rememberOwner(event.teakUserId);
        yield* this.write(event.teakUserId, (ctx) =>
          queueBackendEvent(
            ctx,
            event.event,
            event.teakUserId,
            {},
            { plan: event.plan }
          )
        );
      })
    );
  }

  setUpNewAccount(account: NewAccount): Promise<void> {
    return this.run(
      vault.asOwner(
        account.teakUserId,
        this.write(account.teakUserId, (ctx) => setUpNewAccount(ctx, account))
      )
    );
  }

  serveInbound(call: InboundCall): Promise<InboundAnswer> {
    return this.run(
      vault.asOwner(
        call.teakUserId,
        this.inBackground(call.teakUserId, (bg) =>
          serveInboundInVault(bg, call)
        )
      )
    );
  }

  /** Makes the card of a file that has landed, if its upload said what of. */
  finishUpload(teakUserId: string, key: string): Promise<FinishedUpload> {
    return this.run(
      vault.asOwner(
        teakUserId,
        this.inBackground(teakUserId, (bg) => finishPendingUpload(bg, key))
      )
    );
  }

  cardProcessing(
    teakUserId: string,
    guard?: WorkflowRpcGuard
  ): CardProcessingVault {
    return new CardProcessingVault(this.vaultCall(teakUserId, guard));
  }

  imports(teakUserId: string): ImportVault {
    return new ImportVault(this.vaultCall(teakUserId));
  }

  exports(teakUserId: string): ExportVault {
    return new ExportVault(this.vaultCall(teakUserId));
  }

  completeDispatch(
    teakUserId: string,
    args: Parameters<typeof completeRun>[1]
  ): Promise<null> {
    return this.run(
      vaultCallWrite(
        this.vaultCall(teakUserId),
        Effect.fnUntraced(function* (ctx) {
          yield* completeRun(ctx, args);
          return null;
        })
      )
    );
  }

  private vaultCall(teakUserId: string, guard?: WorkflowRpcGuard): VaultCall {
    return this.runSync(
      Effect.gen({ self: this }, function* () {
        yield* vault.rememberOwner(teakUserId);
        const bg = yield* vault.background(teakUserId);
        const services = yield* Effect.context<VaultEnv | VaultStorage>();
        return {
          bg,
          ...(guard ? { guard } : {}),
          settled: vault
            .armAlarm()
            .pipe(Effect.provide(services), asThrown, Effect.orDie),
        };
      })
    );
  }

  runDevSeed(teakUserId: string, input: DevSeedInput): Promise<SeedResult> {
    return this.run(
      Effect.gen({ self: this }, function* () {
        const env = yield* VaultEnv;
        if (typeof TEAK_DEPLOYED === "undefined" && isLocalDevWorker(env)) {
          return yield* vault.asOwner(
            teakUserId,
            Effect.flatMap(vault.background(teakUserId), (bg) =>
              devSeed(bg, input).pipe(
                Effect.catch((error) => Effect.die(thrownBy(Cause.fail(error))))
              )
            )
          );
        }
        return yield* Effect.die(
          new Error("Dev seeding runs only on a local stack")
        );
      })
    );
  }

  /** Charges a request the Worker answers itself; other calls carry theirs. */
  chargeApiRequest(
    teakUserId: string,
    key: string
  ): Promise<{ ok: boolean; retryAt?: number }> {
    return this.run(
      vault.rememberOwner(teakUserId).pipe(
        Effect.andThen(
          this.withStores((stores, env) =>
            spendApiRequest(stores, env, teakUserId, key)
          )
        ),
        Effect.map((retryAt) =>
          retryAt === null ? { ok: true } : { ok: false, retryAt }
        )
      )
    );
  }

  runSweeps(
    teakUserId: string,
    tasks: string[]
  ): Promise<{ failed: string[] }> {
    return this.run(
      vault.asOwner(teakUserId, vault.runSweeps(teakUserId, tasks))
    );
  }

  backUp(
    teakUserId: string,
    options: { always?: boolean } = {}
  ): Promise<BackupSummary | null> {
    return this.run(vault.backUp(teakUserId, options));
  }

  restoreFromBackup(
    teakUserId: string,
    key: string
  ): Promise<(RestoreSummary & { undo: string | null }) | { refused: string }> {
    return this.run(vault.restoreFromBackup(teakUserId, key));
  }

  restoreRefusal(): string | null {
    return this.runSync(vault.restoreRefusal);
  }

  /** A step of the weekly restore practice, in the vault it uses. */
  practiseRestore(step: DrillStep): Promise<VaultRows> {
    return this.run(practiseRestore(step));
  }

  bookmark(at?: number): Promise<string> {
    return this.run(VaultStorage.use((storage) => storage.bookmark(at)));
  }

  restoreToBookmark(bookmark: string): Promise<{ undo: string }> {
    return this.run(vault.restoreToBookmark(bookmark));
  }

  restart(): void {
    this.runSync(
      VaultStorage.use((storage) =>
        storage.restart("Restarting to restore the vault")
      )
    );
  }

  vectorLedger(): LedgerRow[] {
    return this.runSync(vault.ledger);
  }

  reconcileAfterRecovery(
    before: LedgerRow[]
  ): Promise<
    { applied: false } | { applied: true; embeddings: EmbeddingReconcile }
  > {
    return this.run(vault.reconcileAfterRecovery(before));
  }

  alarm(): Promise<void> {
    return this.run(vault.alarm());
  }

  appliedMigrations(): number {
    return this.runSync(vault.appliedMigrations);
  }

  checkSearchIndexes(): string | null {
    return this.runSync(vault.checkSearchIndexes);
  }

  private write<A, E>(teakUserId: string, work: VaultWork<A, E>) {
    return Effect.gen(function* () {
      const storage = yield* VaultStorage;
      const env = yield* VaultEnv;
      const stores = storage.stores();
      const now = yield* Clock.currentTimeMillis;
      return yield* vaultWrite(
        stores,
        { env, global: stores.global, now, teakUserId },
        work
      ).pipe(
        // Callers see D1's own error, as they always have.
        Effect.catchIf(isGlobalDatabaseFailed, (failed) =>
          Effect.die(failed.cause)
        )
      );
    });
  }

  private inBackground<A>(
    teakUserId: string,
    run: (bg: BackgroundContext) => Effect.Effect<A>
  ) {
    return Effect.flatMap(vault.background(teakUserId), run);
  }

  private withStores<A, E>(
    run: (stores: WriteStores, env: Env) => Effect.Effect<A, E>
  ) {
    return Effect.gen(function* () {
      const storage = yield* VaultStorage;
      const env = yield* VaultEnv;
      return yield* run(storage.stores(), env);
    });
  }
}

export const vaultFor = (env: Pick<Env, "USER_VAULT">, userId: string) =>
  Vaults.make(env.USER_VAULT).stub(userId);

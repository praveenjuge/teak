import { Effect } from "effect";
import { type AccountWrite, accountWriteRun } from "../../account/context";
import type { V1WriteCall } from "../../cards/v1/writes";
import {
  type AppBacked,
  decodeInput,
  givenInput,
  publicShape,
} from "../../reads/v1/appBacked";
import { type V1Answer, v1Json } from "../../reads/v1/envelope";
import { accountContext } from "../accountContext";
import type { AppWrite } from "../appWrite";
import { vaultWrite } from "../run";

// `/v1` writes that shape a domain write's answer
// (src/backend/reads/v1/appBacked.ts): a vault write runs in the caller's
// vault transaction, an account write with the account context, the session
// included.

const ok = (result: unknown): V1Answer => v1Json(200, result);

export const appBackedWrite =
  (
    write: AppWrite,
    { input = () => ({}), output = ok }: AppBacked<V1WriteCall> = {}
  ) =>
  (call: V1WriteCall): Effect.Effect<V1Answer, unknown> =>
    Effect.gen(function* () {
      const args = yield* decodeInput(
        write.args,
        yield* givenInput(input(call))
      );
      const result = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
        write.run(ctx, args)
      );
      return output(publicShape(result), call);
    }).pipe(Effect.withSpan("appBackedWrite"));

export const appBackedAccountWrite =
  (
    write: AccountWrite,
    { input = () => ({}), output = ok }: AppBacked<V1WriteCall> = {}
  ) =>
  (call: V1WriteCall): Effect.Effect<V1Answer, unknown> =>
    Effect.gen(function* () {
      const args = yield* decodeInput(
        write.args,
        yield* givenInput(input(call))
      );
      const ctx = accountContext(call.stores, {
        ...call.prepare,
        requestUrl: call.url,
        session: call.read.session,
      });
      const result = yield* accountWriteRun(write, ctx, args);
      return output(publicShape(result), call);
    }).pipe(Effect.withSpan("appBackedAccountWrite"));

export const bodyObject = (call: V1WriteCall): Record<string, unknown> =>
  call.body !== null &&
  typeof call.body === "object" &&
  !Array.isArray(call.body)
    ? (call.body as Record<string, unknown>)
    : {};

export const noContent = (): V1Answer => ({ status: 204, body: null });

import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { Effect } from "effect";
import { ACCOUNT_WRITES } from "../../account/appWrites";
import { accountWriteRun } from "../../account/context";
import type { V1Write, V1WriteCall } from "../../cards/v1/writes";
import {
  type AppBacked,
  decodeInput,
  publicShape,
} from "../../reads/v1/appBacked";
import { type V1Answer, v1Json } from "../../reads/v1/envelope";
import { accountContext, appWriteFor } from "../app";
import { runWrite } from "../run";

// `/v1` writes answered by the same handler as an app function
// (src/backend/reads/v1/appBacked.ts): a vault write runs in the caller's vault
// transaction, an account write with the account context the app API gives
// it, the session included.

const ok = (result: unknown): V1Answer => v1Json(200, result);

/** A `/v1` write run by an app write's handler. */
export const appBackedWrite =
  (
    fn: AppApiFunctionName,
    { input = () => ({}), output = ok }: AppBacked<V1WriteCall> = {}
  ): V1Write =>
  async (call) => {
    const account = ACCOUNT_WRITES[fn];
    if (account) {
      const args = decodeInput(account.args, input(call));
      const ctx = accountContext(call.stores, {
        ...call.prepare,
        requestUrl: call.url,
        session: call.read.session,
      });
      return output(
        publicShape(
          await Effect.runPromise(accountWriteRun(account, ctx, args))
        ),
        call
      );
    }
    const write = appWriteFor(fn);
    if (!write) {
      throw new Error(`the backend has no write ${fn}`);
    }
    const args = decodeInput(write.args, input(call));
    const result = await runWrite(call.stores, call.prepare, (ctx) =>
      write.run(ctx, args)
    );
    return output(publicShape(result), call);
  };

/** The JSON body as an object, for spreading into a handler's arguments. */
export const bodyObject = (call: V1WriteCall): Record<string, unknown> =>
  call.body !== null &&
  typeof call.body === "object" &&
  !Array.isArray(call.body)
    ? (call.body as Record<string, unknown>)
    : {};

export const noContent = (): V1Answer => ({ status: 204, body: null });

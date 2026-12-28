import { RpcTarget } from "cloudflare:workers";
import { Effect } from "effect";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import { registerObjectInVault } from "../../cardProcessing/vault/ownership";
import {
  bindSourceVersion,
  finishImportJob,
  getFailureReportRows,
  getWorkflowJob,
  setPhase,
} from "./jobs";
import { createBatch, recordFailures, recordPage } from "./staging";

export class ImportVault extends RpcTarget {
  readonly #call: VaultCall;

  constructor(call: VaultCall) {
    super();
    this.#call = call;
  }

  registerObject(args: { exportJobId?: string; key: string; userId: string }) {
    return registerObjectInVault(this.#call, args);
  }

  getImportJob({ jobId }: { jobId: string }) {
    return inVault(this.#call, (ctx) => getWorkflowJob(ctx, jobId));
  }

  setImportPhase(args: Parameters<typeof setPhase>[1]) {
    return inVault(this.#call, (ctx) => setPhase(ctx, args));
  }

  bindImportSource(args: Parameters<typeof bindSourceVersion>[1]) {
    return inVault(this.#call, (ctx) => bindSourceVersion(ctx, args));
  }

  recordImportPage(args: Parameters<typeof recordPage>[1]) {
    return inVault(this.#call, (ctx) => recordPage(ctx, args));
  }

  recordImportFailures(args: Parameters<typeof recordFailures>[1]) {
    return inVault(this.#call, (ctx) => recordFailures(ctx, args));
  }

  createImportBatch(args: Parameters<typeof createBatch>[1]) {
    return inVault(this.#call, (ctx) => createBatch(ctx, args));
  }

  getFailureReportRows(args: Parameters<typeof getFailureReportRows>[1]) {
    return inVault(this.#call, (ctx) => getFailureReportRows(ctx, args));
  }

  finishImportJob(args: Parameters<typeof finishImportJob>[1]) {
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        yield* finishImportJob(ctx, args);
        return null;
      })
    );
  }
}

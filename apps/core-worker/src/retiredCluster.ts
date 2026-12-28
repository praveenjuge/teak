import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import { reportBackgroundError } from "./telemetry";

// The Effect Cluster pilot's four Durable Object classes, kept only so their
// last alarms have somewhere to land before the classes are deleted. A
// singleton's alarm is an old timed job's next run, which `runCrons` does
// now. An entity's or workflow's is work the pilot left unfinished, so it is
// reported.

class Retired extends DurableObject<Env> {
  alarm(): Promise<void> | void {
    console.log("[cluster] retired object woke");
  }
}

class RetiredWork extends Retired {
  override alarm(): Promise<void> {
    return reportBackgroundError(
      this.env,
      undefined,
      new Error("retired_cluster_object_woke"),
      { task: this.constructor.name }
    ).catch(() => undefined);
  }
}

export class ClusterDurableQueue extends RetiredWork {}
export class ClusterEntity extends RetiredWork {}
export class ClusterSingleton extends Retired {}
export class ClusterWorkflow extends RetiredWork {}

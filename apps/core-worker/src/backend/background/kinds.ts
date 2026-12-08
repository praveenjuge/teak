// Registers every outbox kind's spec (`registerDispatchKind`) by importing
// the module that declares it. The dispatcher's own kinds (analytics events,
// object deletions) live in src/background/dispatch.ts; vault tasks
// (`ctx.later`) in src/writes/tasks.ts.
import "./exports/jobs";
import "./imports/runs";
import "../../email/ingest";
import "./onboarding";
import "./processing/anchors";
import "./processing/runs";
import "./purges";
import "../writes/tasks";

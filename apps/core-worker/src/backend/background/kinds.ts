// Registers every outbox kind's spec (`registerDispatchKind`) by importing
// the module that declares it. The dispatcher's own kinds (analytics events,
// object deletions) live in src/background/dispatch.ts; vault tasks
// (`ctx.later`) in src/backend/writes/tasks.ts.
import "../../workflows/export/vault/jobs";
import "../../workflows/import/vault/runs";
import "../../email/ingest";
import "./onboarding";
import "../../workflows/cardProcessing/vault/anchors";
import "../../workflows/cardProcessing/vault/runs";
import "./purges";
import "../writes/tasks";
import "../uploads/fileCards";

import { afterEach, beforeEach } from "bun:test";
import { checkV1Answer } from "@teak/api/answerCheck";
import { Result } from "effect";
import { clearSessionOwners } from "../backend/auth/sessionOwner";
import { watchV1Answers } from "../backend/reads/v1/answerWatch";

// Each test starts with no session owners cached from the last one.
beforeEach(clearSessionOwners);

// Preloaded for every test: each `/v1` answer a vault gives is held to the
// contract (`packages/api`), the schemas the web app, SDK and CLI decode
// answers with. A test whose answers don't fit fails, naming the operation
// and what doesn't fit, so a serializer and its schema change together.

const drift: string[] = [];

watchV1Answers((operationId, answer) => {
  if (answer.status === 204 || !answer.body) {
    return;
  }
  const body = Result.try((): unknown => JSON.parse(answer.body));
  if (Result.isFailure(body)) {
    drift.push(`${operationId} ${answer.status}: the body isn't JSON`);
    return;
  }
  for (const problem of checkV1Answer(
    operationId,
    answer.status,
    body.success
  )) {
    drift.push(`${operationId} ${answer.status}: ${problem}`);
  }
});

afterEach(() => {
  if (drift.length > 0) {
    const found = drift.splice(0);
    throw new Error(
      `A /v1 answer doesn't fit the contract in packages/api:\n${[...new Set(found)].join("\n")}`
    );
  }
});

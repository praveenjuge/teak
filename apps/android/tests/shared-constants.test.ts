import { expect, test } from "bun:test";
import {
  renderSharedConstants,
  SHARED_CONSTANTS_PATH,
} from "../scripts/shared-constants";

test("the Android app's shared constants match packages/shared", async () => {
  const committed = await Bun.file(SHARED_CONSTANTS_PATH).text();
  expect(committed).toBe(renderSharedConstants());
});

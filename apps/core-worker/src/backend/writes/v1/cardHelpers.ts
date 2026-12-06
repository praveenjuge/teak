import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import {
  RefreshMediaUrlRequest,
  StartLinkPasteRequest,
  UndoThumbnailRequest,
} from "@teak/shared/publicApiSchemas/cardHelpers";
import { parseInput } from "../../reads/v1/appBacked";
import { v1Json } from "../../reads/v1/envelope";
import { appBackedWrite } from "./appBacked";
import type { V1Write } from "./cards";

// The `/v1` writes behind Teak's app screens, each run by its app
// function's handler. All are `access: "session"`.

export const CARD_HELPER_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = {
  emptyTrash: appBackedWrite("cards:emptyTrash"),
  refreshCardMediaUrl: appBackedWrite("cards:refreshCardMediaUrl", {
    input: (call) => ({
      ...parseInput(RefreshMediaUrlRequest, call.body),
      cardId: call.params.cardId,
    }),
  }),
  undoCardThumbnail: appBackedWrite(
    "card/thumbnailOverride:undoThumbnailChange",
    {
      input: (call) => ({
        ...parseInput(UndoThumbnailRequest, call.body),
        cardId: call.params.cardId,
      }),
    }
  ),
  checkCardLink: appBackedWrite("card/linkCheck:checkCardLinkForOpen", {
    input: (call) => ({ cardId: call.params.cardId }),
  }),
  startLinkPaste: appBackedWrite("card/pasteLinks:startLinkPaste", {
    input: (call) => parseInput(StartLinkPasteRequest, call.body),
    output: (result) =>
      v1Json(202, { id: (result as { jobId: string }).jobId }),
  }),
};

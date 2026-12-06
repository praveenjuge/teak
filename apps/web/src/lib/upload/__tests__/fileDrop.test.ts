import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { englishTranslator } from "../../englishTranslators";
import {
  capBatchForQueue,
  dataTransferHasFiles,
  describeUploadFailures,
  extractFilesFromDataTransfer,
  formatFileNames,
  formatPartialFailureMessage,
  isBlockedDropTarget,
  summarizeBatchResults,
  uploadFailureKind,
} from "../fileDrop";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const uploadT = englishTranslator("lib.upload");

function makeFile(name: string, type = "text/plain"): File {
  return new File([name], name, { type });
}

function makeItem(
  file: File | null,
  { isDirectory = false, kind = "file" } = {}
): DataTransferItem {
  return {
    kind,
    type: file?.type ?? "",
    getAsFile: () => (isDirectory ? null : file),
    webkitGetAsEntry: () => ({
      isDirectory,
      isFile: !isDirectory,
    }),
  } as unknown as DataTransferItem;
}

function makeDataTransfer({
  items = [],
  files = [],
  types,
}: {
  items?: DataTransferItem[];
  files?: File[];
  types?: string[];
} = {}): DataTransfer {
  return {
    items,
    files,
    types: types ?? (items.length > 0 || files.length > 0 ? ["Files"] : []),
  } as unknown as DataTransfer;
}

describe("extractFilesFromDataTransfer", () => {
  test("returns valid files and skips folders", () => {
    const fileItem = makeItem(makeFile("a.png", "image/png"));
    const folderItem = makeItem(null, { isDirectory: true });
    const { files, rejectedFolder } = extractFilesFromDataTransfer(
      makeDataTransfer({ items: [fileItem, folderItem] })
    );

    expect(files.map((f) => f.name)).toEqual(["a.png"]);
    expect(rejectedFolder).toBe(true);
  });
});

describe("dataTransferHasFiles", () => {
  test("returns false for text-only drags", () => {
    expect(
      dataTransferHasFiles(
        makeDataTransfer({
          items: [makeItem(makeFile("x"), { kind: "string" })],
          types: ["text/plain"],
        })
      )
    ).toBe(false);
  });

  test("ignores a card dragged within the app, even with its image file", () => {
    expect(
      dataTransferHasFiles(
        makeDataTransfer({
          items: [makeItem(makeFile("a.png"))],
          types: ["Files", "application/x-teak-card"],
        })
      )
    ).toBe(false);
  });
});

describe("isBlockedDropTarget", () => {
  const targetIn = (html: string) => {
    const host = document.createElement("div");
    host.innerHTML = html;
    return host.querySelector("[data-target]");
  };

  test.each([
    ["a text field", true, "<input data-target />"],
    ["a textarea", true, "<textarea data-target></textarea>"],
    [
      "a note editor",
      true,
      '<div contenteditable="true"><p data-target>note</p></div>',
    ],
    [
      "a dialog",
      true,
      '<div role="dialog"><button data-target>OK</button></div>',
    ],
    ["a checkbox", false, '<input type="checkbox" data-target />'],
    ["the page", false, "<main><span data-target>card</span></main>"],
  ])("a drop on %s is blocked: %p", (_name, blocked, html) => {
    expect(isBlockedDropTarget(targetIn(html))).toBe(blocked);
  });
});

describe("capBatchForQueue", () => {
  const MAX = 5;

  test("clips batch to remaining capacity", () => {
    const files = [makeFile("a"), makeFile("b"), makeFile("c"), makeFile("d")];
    const result = capBatchForQueue(files, 3, MAX);
    expect(result.accepted.map((f) => f.name)).toEqual(["a", "b"]);
    expect(result.rejectedCount).toBe(2);
    expect(result.totalAfter).toBe(MAX);
  });
});

describe("summarizeBatchResults / formatPartialFailureMessage", () => {
  test("produces partial failure copy per spec", () => {
    const summary = summarizeBatchResults([
      { file: "a", success: true, cardId: "1" },
      { file: "b", success: true, cardId: "2" },
      { file: "c", success: true, cardId: "3" },
      {
        file: "video.mov",
        success: false,
        error: "is too large",
      },
      {
        file: "doc.pdf",
        success: false,
        error: "Unsupported type",
      },
    ]);
    expect(summary.successCount).toBe(3);
    expect(summary.firstFailure?.file).toBe("video.mov");
    expect(formatPartialFailureMessage(summary, uploadT)).toBe(
      "Uploaded 3 of 5 files. Couldn't upload: video.mov and doc.pdf."
    );
  });

  test("explains the server's validation failures in plain words, naming each file", () => {
    const summary = summarizeBatchResults([
      { file: "a.png", success: true, cardId: "1" },
      { file: "b.png", success: true, cardId: "2" },
      { file: "c.png", success: true, cardId: "3" },
      {
        file: "x-empty.txt",
        success: false,
        error: "fileSize must be a positive number",
        errorCode: "INVALID_INPUT",
      },
      {
        file: "notes.exe",
        success: false,
        error: "Unsupported file type",
        errorCode: "INVALID_INPUT",
      },
    ]);
    const message = formatPartialFailureMessage(summary, uploadT);
    expect(message).toBe(
      "Uploaded 3 of 5 files. Empty file, nothing to save: x-empty.txt. Teak can't save this type of file: notes.exe."
    );
    expect(message).not.toContain("fileSize");
  });
});

describe("upload failures", () => {
  test.each([
    [{ error: "fileSize must be a positive number" }, "empty"],
    [{ error: "Unsupported file type" }, "unsupported"],
    [{ error: "anything", errorCode: "UNSUPPORTED_TYPE" }, "unsupported"],
    [{ error: "anything", errorCode: "FILE_TOO_LARGE" }, "tooLarge"],
    [{ error: "fileSize must not exceed 104857600 bytes" }, "tooLarge"],
    [
      { error: "File extension does not match the provided MIME type" },
      "mismatch",
    ],
    [{ error: "anything", errorCode: "TYPE_MISMATCH" }, "mismatch"],
    [{ error: "The upload stopped responding." }, "other"],
  ] as const)("reads %p as %p", (failure, kind) => {
    expect(uploadFailureKind(failure)).toBe(kind);
  });

  test("names up to three files, then says how many more", () => {
    expect(formatFileNames(["a.txt"], uploadT)).toBe("a.txt");
    expect(formatFileNames(["a.txt", "b.txt"], uploadT)).toBe(
      "a.txt and b.txt"
    );
    expect(
      formatFileNames(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"], uploadT)
    ).toBe("a.txt, b.txt, c.txt, and 2 more");
  });

  test("groups files by what went wrong", () => {
    const empty = (file: string) => ({
      error: "fileSize must be a positive number",
      file,
      success: false as const,
    });
    expect(
      describeUploadFailures(
        [
          empty("a.txt"),
          {
            error: "x",
            errorCode: "FILE_TOO_LARGE",
            file: "big.mov",
            success: false,
          },
          empty("b.txt"),
        ],
        uploadT
      )
    ).toBe(
      "Empty files, nothing to save: a.txt and b.txt. Larger than 100 MB: big.mov."
    );
  });

  test("keeps an unknown reason when the files share it, and drops it otherwise", () => {
    expect(
      describeUploadFailures(
        [
          { error: "Network down", file: "a.txt", success: false },
          { error: "Network down", file: "b.txt", success: false },
        ],
        uploadT
      )
    ).toBe("a.txt and b.txt: Network down");
    expect(
      describeUploadFailures(
        [
          { error: "Network down", file: "a.txt", success: false },
          { error: "Timed out", file: "b.txt", success: false },
        ],
        uploadT
      )
    ).toBe("Couldn't upload: a.txt and b.txt.");
  });
});

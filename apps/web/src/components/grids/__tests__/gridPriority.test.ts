import { describe, expect, test } from "bun:test";
import type { CardWithUrls } from "../../cards/types";
import { priorityCardIds } from "../gridPriority";

const notes = (count: number, from = 0): CardWithUrls[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `n${String(from + index)}`,
    type: "text",
  }));
const image = (id: string): CardWithUrls => ({
  id,
  thumbnailUrl: `https://files.example/${id}.webp`,
  type: "image",
});

describe("priorityCardIds", () => {
  test("skips notes so the pictures after them load first", () => {
    const grid: CardWithUrls[] = [
      ...notes(10),
      {
        id: "link",
        linkPreviewImageUrl: "https://x.example/a.png",
        type: "link",
      },
      image("img"),
      { id: "quote", type: "quote" },
      {
        id: "video",
        thumbnailUrl: "https://files.example/v.jpg",
        type: "video",
      },
      {
        id: "doc",
        thumbnailUrl: "https://files.example/d.jpg",
        type: "document",
      },
      { id: "audio", type: "audio" },
    ];
    expect([...priorityCardIds(grid)]).toEqual(["link", "img", "video", "doc"]);
  });

  test("skips links and files that have no picture yet", () => {
    const grid: CardWithUrls[] = [
      { id: "bare-link", type: "link" },
      { id: "doc", type: "document" },
      { id: "video", type: "video" },
      {
        id: "shot",
        screenshotUrl: "https://files.example/s.jpg",
        type: "link",
      },
    ];
    expect([...priorityCardIds(grid)]).toEqual(["shot"]);
  });

  test("stops at the count", () => {
    const grid = Array.from({ length: 15 }, (_, i) => image(`i${String(i)}`));
    expect(priorityCardIds(grid, 3).size).toBe(3);
    expect(priorityCardIds(grid).size).toBe(10);
  });

  test("leaves pictures past the first screen lazy", () => {
    expect(priorityCardIds([...notes(20), image("late")]).size).toBe(0);
  });
});

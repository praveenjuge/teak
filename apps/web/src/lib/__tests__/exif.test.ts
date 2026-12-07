import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { englishTranslator } from "../englishTranslators";
import {
  type ExifTranslator,
  formatCamera,
  formatExifFields as formatExifFieldsIn,
  formatExposureTime,
  type ImageExif,
} from "../exif";

const formatExifFields = (exif: Parameters<typeof formatExifFieldsIn>[0]) =>
  formatExifFieldsIn(exif, englishTranslator("lib.exif"));

// ICU versions join a date and a time with ", " or " at " (Bun on macOS uses
// the system's); either is right, so compare with one join.
const oneJoin = (value: string | undefined) => value?.replace(" at ", ", ");

const takenValue = (exif: Parameters<typeof formatExifFields>[0]) =>
  oneJoin(
    formatExifFields(exif).find((field) => field.label === "Taken")?.value
  );

describe("formatExifFields", () => {
  test("lists a full photo's facts in reading order", () => {
    const fields = formatExifFields({
      exposureTime: 1 / 250,
      fNumber: 1.8,
      focalLength: 50,
      iso: 400,
      make: "Canon",
      model: "Canon EOS R5",
      takenAtClock: Date.UTC(2026, 4, 17, 9, 0, 5),
    });
    expect(fields.map((field) => field.label)).toEqual([
      "Camera",
      "Taken",
      "Exposure",
      "Aperture",
      "Focal length",
      "ISO",
    ]);
    expect(fields).toContainEqual({ label: "Camera", value: "Canon EOS R5" });
    expect(fields).toContainEqual({ label: "Exposure", value: "1/250 s" });
    expect(fields).toContainEqual({ label: "Aperture", value: "f/1.8" });
    expect(fields).toContainEqual({ label: "Focal length", value: "50 mm" });
    expect(fields).toContainEqual({ label: "ISO", value: "400" });
    expect(
      oneJoin(fields.find((field) => field.label === "Taken")?.value)
    ).toBe("May 17, 2026, 09:00 AM");
  });

  test("never shows GPS coordinates, even when they are the only facts", () => {
    expect(formatExifFields({ latitude: 48.8584, longitude: 2.2945 })).toEqual(
      []
    );
    const rendered = JSON.stringify(
      formatExifFields({ iso: 100, latitude: 48.8584, longitude: 2.2945 })
    );
    expect(rendered).not.toContain("48.8");
    expect(rendered).not.toContain("2.29");
    expect(rendered.toLowerCase()).not.toMatch(
      /latitude|longitude|location|gps/u
    );
  });

  test.each([
    ["no exif", undefined],
    ["null exif", null],
    ["empty exif", {}],
    [
      "only invalid numbers",
      {
        exposureTime: 0,
        fNumber: -2,
        focalLength: Number.NaN,
        iso: Number.POSITIVE_INFINITY,
      },
    ],
    ["blank text", { make: "   ", model: "" }],
  ])("shows nothing for %s", (_label, exif) => {
    expect(formatExifFields(exif as never)).toEqual([]);
  });

  test("drops a trailing .0 and rounds odd values", () => {
    expect(formatExifFields({ fNumber: 8, focalLength: 23.99 })).toEqual([
      { label: "Aperture", value: "f/8" },
      { label: "Focal length", value: "24 mm" },
    ]);
  });
});

// takenAtClock is the camera's clock time encoded as UTC. Run these in zones
// far from UTC, where reading it as an instant moves the hour and the date.
const VIEWER_ZONES = ["America/Los_Angeles", "Pacific/Auckland"];
const originalTz = process.env.TZ;

describe.each(VIEWER_ZONES)("Taken, viewed in %s", (zone) => {
  beforeAll(() => {
    process.env.TZ = zone;
  });

  afterAll(() => {
    if (originalTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTz;
    }
  });

  test.each([
    [Date.UTC(2026, 4, 17, 9, 0, 5), "May 17, 2026, 09:00 AM"],
    [Date.UTC(2026, 4, 17, 0, 30), "May 17, 2026, 12:30 AM"],
    [Date.UTC(2026, 4, 17, 23, 45), "May 17, 2026, 11:45 PM"],
    [Date.UTC(2026, 11, 31, 23, 59), "Dec 31, 2026, 11:59 PM"],
  ])("shows the camera's clock time %p as %p", (takenAtClock, expected) => {
    expect(takenValue({ takenAtClock })).toBe(expected);
  });

  test.each([
    [330, "May 17, 2026, 09:00 AM UTC+5:30"],
    [-480, "May 17, 2026, 09:00 AM UTC-8"],
    [-570, "May 17, 2026, 09:00 AM UTC-9:30"],
    [0, "May 17, 2026, 09:00 AM UTC"],
  ])("names the recorded offset %p", (takenAtOffset, expected) => {
    expect(
      takenValue({ takenAtClock: Date.UTC(2026, 4, 17, 9), takenAtOffset })
    ).toBe(expected);
  });

  test.each([Number.NaN, 5.5, 15 * 60, -15 * 60])(
    "leaves out an unbelievable offset %p",
    (takenAtOffset) => {
      expect(
        takenValue({ takenAtClock: Date.UTC(2026, 4, 17, 9), takenAtOffset })
      ).toBe("May 17, 2026, 09:00 AM");
    }
  );

  test("shows no Taken time without the camera's clock time", () => {
    expect(takenValue({ iso: 400, takenAtOffset: 330 })).toBeUndefined();
  });
});

describe("formatCamera", () => {
  test.each([
    ["Apple", "iPhone 17 Pro", "Apple iPhone 17 Pro"],
    ["Canon", "Canon EOS R5", "Canon EOS R5"],
    ["NIKON CORPORATION", "NIKON Z 8", "NIKON Z 8"],
    ["  FUJIFILM ", "  X-T5  ", "FUJIFILM X-T5"],
    ["Sony", undefined, "Sony"],
    [undefined, "Pixel 9", "Pixel 9"],
  ])("%p + %p reads %p", (make, model, expected) => {
    expect(formatCamera(make, model)).toBe(expected);
  });

  test("returns null with neither make nor model", () => {
    expect(formatCamera(undefined, " ")).toBeNull();
  });
});

describe("formatExposureTime", () => {
  test.each([
    [1 / 4000, "1/4000 s"],
    [1 / 60, "1/60 s"],
    [1 / 4, "1/4 s"],
    [0.3, "0.3 s"],
    [1 / 3, "0.3 s"],
    [0.4, "0.4 s"],
    [0.6, "0.6 s"],
    [0.8, "0.8 s"],
    [1, "1 s"],
    [2.5, "2.5 s"],
    [30, "30 s"],
  ])("%p seconds reads %p", (seconds, expected) => {
    expect(formatExposureTime(seconds)).toBe(expected);
  });

  test.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined])(
    "ignores %p",
    (seconds) => {
      expect(formatExposureTime(seconds)).toBeNull();
    }
  );
});

// Apple's ExifFacts.rows and Android's Exif.rows run these rows too.
const exifRows = (
  JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        "../../../../../packages/shared/__tests__/fixtures/exif.json"
      ),
      "utf8"
    )
  ) as {
    rows: { exif: ImageExif; fields: [string, string][]; name: string }[];
  }
).rows;

const labelKey = ((key: string) => key) as unknown as ExifTranslator;

describe("exif.json", () => {
  test.each(exifRows)("$name", ({ exif, fields }) => {
    expect(
      formatExifFieldsIn(exif, labelKey, "en-US").map(({ label, value }) => [
        label,
        oneJoin(value),
      ])
    ).toEqual(fields);
  });
});

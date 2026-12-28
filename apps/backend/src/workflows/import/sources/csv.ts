import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { Effect, Result, Stream } from "effect";
import { Csv } from "effect/encoding";
import {
  type ImportSourceError,
  invalidSource,
  overLimit,
} from "./sourceItems";

const MAX_CSV_COLUMNS = 256;
const MAX_QUOTE_RECOVERIES = 3;

export type CsvDelimiter = "," | ";" | "\t";

export interface CsvLimits {
  delimiter?: CsvDelimiter;
  maxRows?: number;
}

export type CsvRowProblem = "unclosed_quote" | "text_after_quote";

export interface CsvRecords {
  numbers: number[];
  problems: Map<number, CsvRowProblem>;
  rows: string[][];
}

const tooManyRows = (maxRows: number) =>
  overLimit(`CSV exceeds ${maxRows.toLocaleString("en-US")} rows`);

const tooManyColumns = () => invalidSource("CSV has too many columns");

/**
 * The rows of a well-formed RFC 4180 file, read by effect/encoding's Csv;
 * null when the file isn't one (a stray quote, text after a closing quote),
 * so the caller reads it with the lenient `parseCsvRecords`. Keeps the same
 * rows that does: the first, and every other row with text in it.
 */
export const strictCsvRows = (
  input: string,
  delimiter: CsvDelimiter,
  maxRows: number
): Result.Result<string[][] | null, ImportSourceError> => {
  let first = true;
  const kept = (row: Csv.Row) => {
    const keep = first || !isEmptyRow([...row]);
    first = false;
    return keep;
  };
  const read = Effect.runSync(
    Effect.result(
      Stream.make(input).pipe(
        Stream.pipeThroughChannel(Csv.decodeString({ delimiter })),
        Stream.filter(kept),
        Stream.take(maxRows + 2),
        Stream.runCollect
      )
    )
  );
  if (Result.isFailure(read)) {
    return Result.succeed(null);
  }
  const rows = read.success.map((row) => [...row]);
  if (rows.length > maxRows + 1) {
    return tooManyRows(maxRows);
  }
  if (rows.some((row) => row.length > MAX_CSV_COLUMNS)) {
    return tooManyColumns();
  }
  return Result.succeed(rows);
};

/**
 * RFC 4180: quoted fields, embedded commas and newlines, `""` escaping, and
 * CRLF/LF/CR line endings. A file that isn't well formed is read leniently
 * by `parseCsvRecords`.
 */
export const parseCsvRows = (
  input: string,
  limits?: CsvLimits
): Result.Result<string[][], ImportSourceError> =>
  Result.gen(function* () {
    const strict = yield* strictCsvRows(
      input,
      limits?.delimiter ?? ",",
      limits?.maxRows ?? MAX_IMPORT_CARDS
    );
    return strict ?? (yield* parseCsvRecords(input, limits)).rows;
  });

interface ScanOptions {
  delimiter: CsvDelimiter;
  lineQuotes: false | "first" | "all";
  maxRows: number;
}

function scanCsv(
  input: string,
  from: number,
  recordsBefore: number,
  options: ScanOptions,
  out: CsvRecords
): Result.Result<
  { records: number; rowStart: number } | null,
  ImportSourceError
> {
  const { delimiter, maxRows } = options;
  const length = input.length;
  let lineQuotes = options.lineQuotes !== false;
  let records = recordsBefore;
  let row: string[] = [];
  let parts: string[] = [];
  let problem: CsvRowProblem | undefined;
  let fieldStart = from;
  let rowStart = from;
  let inQuotes = false;
  let quoted = false;
  let quoteSpannedLine = false;
  let index = from;
  // A limit passed ends the scan at the next character.
  let refused: Result.Result<never, ImportSourceError> | undefined;
  const endField = () => {
    if (row.length >= MAX_CSV_COLUMNS) {
      refused ??= tooManyColumns();
      return;
    }
    parts.push(input.slice(fieldStart, index));
    row.push(parts.length === 1 ? (parts[0] ?? "") : parts.join(""));
    parts = [];
    quoted = false;
    fieldStart = index + 1;
  };
  const endRow = () => {
    endField();
    records += 1;
    if (out.rows.length === 0 || !isEmptyRow(row)) {
      if (out.rows.length > maxRows) {
        refused ??= tooManyRows(maxRows);
        return;
      }
      if (problem) {
        out.problems.set(out.rows.length, problem);
      }
      out.rows.push(row);
      out.numbers.push(records);
    }
    row = [];
    problem = undefined;
    if (options.lineQuotes === "first") {
      lineQuotes = false;
    }
  };
  while (index < length && !refused) {
    const char = input[index];
    const lineBreak = char === "\r" || char === "\n";
    if (inQuotes) {
      if (char === '"') {
        parts.push(input.slice(fieldStart, index));
        if (input[index + 1] === '"') {
          parts.push('"');
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
        fieldStart = index;
        continue;
      }
      if (!(lineQuotes && lineBreak)) {
        if (lineBreak) {
          quoteSpannedLine = true;
        }
        index += 1;
        continue;
      }
      // This quote never closes, so it ends with its line.
      inQuotes = false;
      problem = "unclosed_quote";
    }
    if (char === '"' && index === fieldStart && !quoted && !parts.length) {
      inQuotes = true;
      quoted = true;
      quoteSpannedLine = false;
      index += 1;
      fieldStart = index;
      continue;
    }
    if (char === delimiter) {
      endField();
    } else if (lineBreak) {
      endRow();
      if (char === "\r" && input[index + 1] === "\n") {
        index += 1;
        fieldStart = index + 1;
      }
      rowStart = index + 1;
    } else if (quoted && char !== " ") {
      if (!lineQuotes && quoteSpannedLine) {
        // A quote that opened on an earlier line closed on a quote that
        // opens a later row's cell (`"https://a,x` then `"https://b",y`):
        // it was a stray quote, so read its row again ending it at its line.
        return Result.succeed({ records, rowStart });
      }
      // `"a"b`: RFC 4180 allows nothing between a closing quote and the
      // separator.
      problem ??= "text_after_quote";
    }
    index += 1;
  }
  if (refused) {
    return refused;
  }
  if (inQuotes) {
    if (!lineQuotes) {
      return Result.succeed({ records, rowStart });
    }
    problem = "unclosed_quote";
  }
  if (fieldStart < length || parts.length || row.length) {
    endRow();
  }
  return refused ?? Result.succeed(null);
}

/**
 * `parseCsvRows`, plus each row's record number as a spreadsheet shows it:
 * blank records are skipped but still counted, and a quoted cell spanning
 * several lines stays one record.
 *
 * Lenient where RFC 4180 is strict, and every such row is listed in
 * `problems`: a quote only opens at the start of a cell (`5" screen` keeps
 * its quote), text after a closing quote stays in the cell, and a quote still
 * open at the end of the file ends with its own line instead of swallowing
 * every row after it.
 */
export function parseCsvRecords(
  input: string,
  { maxRows = MAX_IMPORT_CARDS, delimiter = "," }: CsvLimits = {}
): Result.Result<CsvRecords, ImportSourceError> {
  const out: CsvRecords = { numbers: [], problems: new Map(), rows: [] };
  let from = 0;
  let records = 0;
  for (let attempt = 0; ; attempt += 1) {
    let lineQuotes: ScanOptions["lineQuotes"] = "first";
    if (attempt === 0) {
      lineQuotes = false;
    } else if (attempt > MAX_QUOTE_RECOVERIES) {
      lineQuotes = "all";
    }
    const scanned = scanCsv(
      input,
      from,
      records,
      { delimiter, lineQuotes, maxRows },
      out
    );
    if (Result.isFailure(scanned)) {
      return Result.fail(scanned.failure);
    }
    const unclosed = scanned.success;
    if (!unclosed) {
      return Result.succeed(out);
    }
    from = unclosed.rowStart;
    records = unclosed.records;
  }
}

/**
 * The separator a spreadsheet used: a comma, unless the header line has none
 * and has semicolons or tabs instead (Excel writes semicolons in many
 * European locales).
 */
export function detectCsvDelimiter(input: string): CsvDelimiter {
  const header =
    input
      .split(/\r\n|\r|\n/, 20)
      .find((line) => line.trim() !== "")
      ?.replace(/"(?:[^"]|"")*"/g, "") ?? "";
  const count = (character: string) => header.split(character).length - 1;
  if (count(",") > 0) {
    return ",";
  }
  const tabs = count("\t");
  const semicolons = count(";");
  if (tabs === 0 && semicolons === 0) {
    return ",";
  }
  return tabs > semicolons ? "\t" : ";";
}

export function isEmptyRow(row: string[]): boolean {
  return row.every((cell) => cell.trim() === "");
}

export interface CsvTable {
  cell: (row: string[], column: string) => string;
  has: (column: string) => boolean;
  rows: string[][];
}

export const readCsvTable = (
  input: string,
  limits?: CsvLimits
): Result.Result<CsvTable, ImportSourceError> =>
  Result.gen(function* () {
    const text = input.charCodeAt(0) === 0xfe_ff ? input.slice(1) : input;
    const [header, ...rows] = yield* parseCsvRows(text, limits);
    if (!header || isEmptyRow(header)) {
      return yield* invalidSource("CSV is empty");
    }
    const columns = new Map<string, number>();
    header.forEach((name, index) => {
      const key = name.trim().toLowerCase();
      if (key && !columns.has(key)) {
        columns.set(key, index);
      }
    });
    return {
      has: (column) => columns.has(column.toLowerCase()),
      cell: (row, column) => {
        const index = columns.get(column.toLowerCase());
        return index === undefined ? "" : (row[index] ?? "").trim();
      },
      rows: rows.filter((row) => !isEmptyRow(row)),
    };
  });

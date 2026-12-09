import { DateTime } from "luxon";
import { PLATFORMS, TARGET_KINDS, type Platform, type TargetKind } from "./types";

/** The exact header every bulk CSV must start with. */
export const CSV_HEADER = "date,time,platform,kind,content";

/** The most rows one import accepts; the rest is reported and ignored. */
export const MAX_CSV_ROWS = 200;

/** The longest content one row may carry. */
export const MAX_CSV_CONTENT = 5000;

export interface CsvRow {
  /** The 1-based line the record starts on. */
  line: number;
  /** The UTC instant for the row's date and time in the site timezone. */
  scheduledAt: string;
  platform: Platform;
  kind: TargetKind;
  content: string;
}

export interface CsvError {
  line: number;
  message: string;
}

export interface ParsedCsv {
  rows: CsvRow[];
  errors: CsvError[];
}

interface CsvRecord {
  line: number;
  fields: string[];
}

/**
 * Splits RFC 4180 text into records: quoted fields, doubled quotes inside
 * them, embedded newlines, and CRLF or LF line endings. Each record keeps the
 * line it started on, so a multi-line quoted post still reports its own line.
 */
function parseRecords(text: string): { records: CsvRecord[]; errors: CsvError[] } {
  const records: CsvRecord[] = [];
  const errors: CsvError[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let recordLine = 1;

  const endField = () => {
    fields.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    records.push({ line: recordLine, fields });
    fields = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
      continue;
    }

    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === ",") {
      endField();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      field += char;
    }
  }

  if (quoted) errors.push({ line: recordLine, message: "Unclosed quote." });
  if (field !== "" || fields.length > 0) endRecord();

  return { records, errors };
}

function isBlank(record: CsvRecord): boolean {
  return record.fields.length === 1 && record.fields[0].trim() === "";
}

/** Parses and validates one data record, returning either a row or its error. */
function parseRow(record: CsvRecord, timezone: string): CsvRow | CsvError {
  if (record.fields.length !== 5) {
    return {
      line: record.line,
      message: `Expected 5 columns (${CSV_HEADER}), got ${record.fields.length}.`,
    };
  }

  const [rawDate, rawTime, rawPlatform, rawKind, content] = record.fields;
  const date = rawDate.trim();
  const time = rawTime.trim();
  const platform = rawPlatform.trim().toLowerCase();
  const kind = rawKind.trim().toLowerCase();

  // A real calendar date and a 24-hour time, read in the site timezone.
  const validFormat = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  const when = validFormat ? DateTime.fromISO(`${date}T${time}`, { zone: timezone }) : null;
  if (!when || !when.isValid) return { line: record.line, message: "Invalid date or time." };

  if (!(PLATFORMS as readonly string[]).includes(platform)) {
    return {
      line: record.line,
      message: `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(", ")}.`,
    };
  }
  if (!(TARGET_KINDS as readonly string[]).includes(kind)) {
    return {
      line: record.line,
      message: `Unknown kind "${kind}". Use one of: ${TARGET_KINDS.join(", ")}.`,
    };
  }
  if (!content.trim()) return { line: record.line, message: "Content is required." };
  if (content.length > MAX_CSV_CONTENT) {
    return { line: record.line, message: `Content is too long (max ${MAX_CSV_CONTENT} characters).` };
  }

  const scheduledAt = when.toUTC().toISO({ suppressMilliseconds: true });
  if (!scheduledAt) return { line: record.line, message: "Invalid date or time." };

  return {
    line: record.line,
    scheduledAt,
    platform: platform as Platform,
    kind: kind as TargetKind,
    content,
  };
}

/**
 * Turns a bulk-scheduling CSV into rows ready for `createPost`, collecting
 * per-line errors instead of stopping at the first bad one. The header row is
 * required; rows past the cap are reported and ignored.
 */
export function parseScheduledCsv(text: string, timezone = "UTC"): ParsedCsv {
  const { records, errors } = parseRecords(text);
  const [header, ...data] = records.filter((record) => !isBlank(record));

  const headerMatches = header &&
    header.fields.map((field) => field.trim().toLowerCase()).join(",") === CSV_HEADER;
  if (!headerMatches) {
    errors.push({
      line: header?.line ?? 1,
      message: `The first line must be the header: ${CSV_HEADER}.`,
    });
    return { rows: [], errors };
  }

  const rows: CsvRow[] = [];
  data.forEach((record, index) => {
    if (index >= MAX_CSV_ROWS) {
      if (index === MAX_CSV_ROWS) {
        errors.push({
          line: record.line,
          message: `At most ${MAX_CSV_ROWS} rows can be imported at once. Split the file and try again.`,
        });
      }
      return;
    }
    const parsed = parseRow(record, timezone);
    if ("message" in parsed) errors.push(parsed);
    else rows.push(parsed);
  });

  errors.sort((a, b) => a.line - b.line);
  return { rows, errors };
}

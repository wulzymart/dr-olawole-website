import { expect, it, vi } from "vitest";
import { parseScheduledCsv } from "./csv";

vi.mock("server-only", () => ({}));

it("parses valid rows and reports bad lines without stopping", () => {
  const csv = [
    "date,time,platform,kind,content",
    "2026-12-10,09:00,x,post,Hello",
    "2026-13-01,09:00,x,post,Bad date",
    "2026-12-11,10:30,instagram,reel,\"A reel, with a comma\"",
  ].join("\n");
  const { rows, errors } = parseScheduledCsv(csv);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ line: 2, platform: "x", kind: "post", content: "Hello" });
  expect(rows[1].content).toBe("A reel, with a comma");
  expect(errors).toEqual([{ line: 3, message: "Invalid date or time." }]);
});

it("rejects an unknown platform and a header mismatch", () => {
  expect(parseScheduledCsv("date,time,platform,kind,content\n2026-12-10,09:00,myspace,post,Hi").errors[0].message).toContain("Unknown platform");
  expect(parseScheduledCsv("a,b\n1,2").errors[0].message).toContain("date,time,platform,kind,content");
});

it("reads escaped quotes, CRLF line endings and blank lines", () => {
  const csv = [
    "date,time,platform,kind,content",
    "",
    "2026-12-10,09:00,linkedin,post,\"He said \"\"hello\"\"\"",
    "2026-12-11,10:00,x,post,Second",
  ].join("\r\n");
  const { rows, errors } = parseScheduledCsv(csv);
  expect(errors).toEqual([]);
  expect(rows.map((row) => row.content)).toEqual(['He said "hello"', "Second"]);
  expect(rows.map((row) => row.line)).toEqual([3, 4]);
});

it("validates each column and caps the file at 200 rows", () => {
  const header = "date,time,platform,kind,content";
  expect(parseScheduledCsv(`${header}\n2026-12-10,9:00,x,post,Hi`).errors[0].message).toBe("Invalid date or time.");
  expect(parseScheduledCsv(`${header}\n2026-12-10,09:00,x,post,`).errors[0].message).toBe("Content is required.");
  expect(parseScheduledCsv(`${header}\n2026-12-10,09:00,x,blog,Hi`).errors[0].message).toContain("Unknown kind");
  expect(parseScheduledCsv(`${header}\n2026-12-10,09:00,x,post,${"x".repeat(5001)}`).errors[0].message).toContain("5000");

  const many = [
    header,
    ...Array.from({ length: 201 }, (_, index) => `2026-12-10,09:00,x,post,Row ${index + 1}`),
  ].join("\n");
  const parsed = parseScheduledCsv(many);
  expect(parsed.rows).toHaveLength(200);
  expect(parsed.errors).toHaveLength(1);
  expect(parsed.errors[0].line).toBe(202);
});

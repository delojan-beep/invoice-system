import { describe, expect, it } from "vitest";
import { detectDelimiter, parseCsv } from "./csv-parse";

describe("parseCsv", () => {
  it("reads plain comma-separated rows", () => {
    expect(parseCsv("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("keeps commas, doubled quotes and line breaks inside quoted fields", () => {
    const text = 'Date,Description\r\n2026-11-01,"AWS, EMEA ""Reserved""\nsecond line"\r\n';
    expect(parseCsv(text)).toEqual([
      ["Date", "Description"],
      ["2026-11-01", 'AWS, EMEA "Reserved"\nsecond line'],
    ]);
  });

  it("strips a UTF-8 byte order mark", () => {
    expect(parseCsv("\uFEFFDate,Amount\n2026-11-01,5")).toEqual([
      ["Date", "Amount"],
      ["2026-11-01", "5"],
    ]);
  });

  it("handles CRLF line endings and a missing final newline", () => {
    expect(parseCsv("a,b\r\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("skips blank lines", () => {
    expect(parseCsv("a,b\n\n1,2\n\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps empty cells", () => {
    expect(parseCsv("a,,c\n,,\n")).toEqual([
      ["a", "", "c"],
      ["", "", ""],
    ]);
  });

  it("uses a semicolon delimiter when the header has more semicolons", () => {
    expect(parseCsv('Date;"Amount, EUR";Note\n01.11.2026;"1.234,50";x\n')).toEqual([
      ["Date", "Amount, EUR", "Note"],
      ["01.11.2026", "1.234,50", "x"],
    ]);
  });

  it("ignores delimiters inside quotes when detecting", () => {
    expect(detectDelimiter('"a;b;c",d\n1;2;3')).toBe(",");
    expect(detectDelimiter("a;b;c\n1,2,3")).toBe(";");
  });
});

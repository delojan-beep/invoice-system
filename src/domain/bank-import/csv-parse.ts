// A small RFC 4180 CSV reader for bank statements. Handles quoted fields, doubled quotes,
// commas, quotes and line breaks inside quotes, CRLF and LF line endings, a UTF-8 BOM,
// and either ',' or ';' as the delimiter (banks in Europe and Sri Lanka use ';' sometimes).

export type Delimiter = "," | ";";

/** Picks ';' or ',' from the first line, whichever appears more often outside quotes. */
export function detectDelimiter(text: string): Delimiter {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch === ",") commas++;
    else if (!inQuotes && ch === ";") semicolons++;
  }
  return semicolons > commas ? ";" : ",";
}

/** Parses CSV text into records of trimmed-nothing raw cells. Blank lines are skipped. */
export function parseCsv(input: string, delimiter?: Delimiter): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const sep = delimiter ?? detectDelimiter(text);

  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  const endField = () => {
    record.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    // A line with nothing on it (or only spaces) is not a record.
    if (!(record.length === 1 && record[0].trim() === "")) records.push(record);
    record = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
    } else if (ch === sep) {
      endField();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endRecord();
      // CRLF is one line break; a lone CR or LF is one too.
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }

  // The last record needs no trailing newline.
  if (field !== "" || record.length > 0) endRecord();
  return records;
}

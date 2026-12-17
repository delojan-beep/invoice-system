"use server";

import { ApiError, GoogleGenAI } from "@google/genai";
import { requireAccess } from "@/src/auth/dal";
import type { ColumnMapping } from "@/src/domain/bank-import/mapping";
import type { RawTable } from "@/src/domain/bank-import/types";
import { readStatement, statementToTable, type StatementOutcome } from "@/src/domain/statement-reading";

// Reads a bank statement PDF with Gemini and returns its rows as a table for the import wizard.
// Nothing is written here: the preview and import actions in ../../actions save the rows after the
// person has checked them.

const MAX_PDF_BYTES = 3.5 * 1024 * 1024;
// Waits before each retry of a busy reader (503 or 429): three retries in all.
const RETRY_DELAYS_MS = [2000, 4000, 8000];

const NOT_SET_UP = "Reading PDF statements is not set up (GEMINI_API_KEY missing). Upload a CSV instead.";
const BUSY = "The reading service is busy. Try again in a minute, or upload a CSV.";
const NOT_READ = "The statement couldn't be read. Try again, or upload a CSV.";

export type ReadStatementResult =
  | { table: RawTable; mapping: ColumnMapping; currency: string | null; rowCount: number }
  | { error: string };

export async function readStatementPdf(formData: FormData): Promise<ReadStatementResult> {
  await requireAccess(["accounts", "admin"]);

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF statement to read." };
  if (file.size > MAX_PDF_BYTES) {
    return { error: "That PDF is over 3.5 MB. Split the statement by date, or upload a CSV." };
  }

  // Check the content, not the file name or type: a real PDF starts with "%PDF-".
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { error: "That file is not a PDF. Upload a PDF statement or a CSV." };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { error: NOT_SET_UP };

  let outcome: StatementOutcome;
  try {
    outcome = await readWithRetry(new GoogleGenAI({ apiKey }), bytes.toString("base64"));
  } catch (err) {
    if (isBusy(err)) return { error: BUSY };
    console.error("Reading a PDF statement failed", err);
    return { error: NOT_READ };
  }

  if (!outcome.ok) return { error: outcome.error };
  if (outcome.reading.rows.length === 0) return { error: "No transactions were found in this statement." };

  const { table, mapping } = statementToTable(outcome.reading);
  return {
    table,
    mapping,
    currency: outcome.reading.currency?.toUpperCase() ?? null,
    rowCount: table.rows.length,
  };
}

function isBusy(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 503 || err.status === 429);
}

async function readWithRetry(client: GoogleGenAI, pdfBase64: string): Promise<StatementOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readStatement(client, pdfBase64);
    } catch (err) {
      if (!isBusy(err) || attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

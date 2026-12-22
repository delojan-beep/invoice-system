"use client";

import { useState, useTransition } from "react";
import { parseCsv } from "@/src/domain/bank-import/csv-parse";
import { wisePreset } from "@/src/domain/bank-import/wise";
import {
  findHeader,
  guessMapping,
  mapRows,
  mappingProblems,
  type ColumnMapping,
} from "@/src/domain/bank-import/mapping";
import { DATE_FORMATS, type ImportResult, type ImportSource, type RawTable } from "@/src/domain/bank-import/types";
import { formatMoney, type CurrencyInfo } from "@/src/domain/money";
import { Btn, Input, Label, Message, Select } from "@/src/ui/controls";
import { commitBankImport, previewBankImport, type ImportCounts } from "../../actions";
import { readStatementPdf } from "./pdf-actions";

// Steps: choose the account and file, map the columns, preview, import. A CSV is read and
// parsed in the browser. A PDF statement is read by Gemini on the server and comes back as a table
// with the mapping filled in; either way only the normalised rows go to the server, which counts
// duplicates and flags employee payouts before anything is written.

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 3.5 * 1024 * 1024;
const PREVIEW_ROWS = 20;

type Account = { id: string; name: string; currencyCode: string; csvMapping: unknown };
type Step = "file" | "map" | "preview" | "done";

const EMPTY_MAPPING: ColumnMapping = { date: "", description: "", dateFormat: "YYYY-MM-DD", decimalSeparator: ".", flipSign: false };

export function ImportWizard({
  accounts,
  currencies,
  initialAccount,
}: {
  accounts: Account[];
  currencies: CurrencyInfo[];
  initialAccount: string;
}) {
  const [step, setStep] = useState<Step>("file");
  const [accountId, setAccountId] = useState(accounts.some((a) => a.id === initialAccount) ? initialAccount : "");
  const [fileName, setFileName] = useState("");
  const [table, setTable] = useState<RawTable | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>(EMPTY_MAPPING);
  const [amountMode, setAmountMode] = useState<"single" | "split">("single");
  const [source, setSource] = useState<ImportSource>("csv");
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [counts, setCounts] = useState<ImportCounts | null>(null);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [pending, startTransition] = useTransition();

  const account = accounts.find((a) => a.id === accountId);
  const currencyByCode = new Map(currencies.map((c) => [c.code, c]));
  const accountCurrency = account ? currencyByCode.get(account.currencyCode) : undefined;
  const ctx = {
    defaultCurrency: account?.currencyCode ?? "",
    currencies: Object.fromEntries(currencies.map((c) => [c.code, c.decimal_places])),
  };
  const headers = table?.headers ?? [];
  const problems = table ? mappingProblems(headers, mapping, ctx) : [];

  async function readFile(file: File) {
    setError(undefined);
    setMessage(undefined);
    if (!account) return setError("Choose the bank account first.");
    if (isPdf(file)) return readPdf(file);
    if (file.size > MAX_BYTES) return setError("That file is over 5 MB. Split the statement by date and import each part.");
    if (!/\.(csv|txt)$/i.test(file.name) && !file.type.includes("csv") && !file.type.startsWith("text/")) {
      return setError("Upload a CSV or PDF bank statement.");
    }

    const records = parseCsv(await file.text());
    if (records.length < 2) return setError("This file has no transactions in it.");
    const next: RawTable = { headers: records[0].map((h) => h.trim()), rows: records.slice(1) };

    // Saved mapping for this account first, then the Wise preset, then a rough guess. The user can change any of it.
    const saved = account.csvMapping as ColumnMapping | null;
    const savedUsable = saved && saved.date && findHeader(next.headers, saved.date) ? saved : null;
    const preset = wisePreset(next.headers);
    const start: ColumnMapping = savedUsable ?? { ...EMPTY_MAPPING, ...guessMapping(next.headers), ...(preset ?? {}) };
    setAmountMode(start.moneyOut || start.moneyIn ? "split" : "single");

    setFileName(file.name);
    setSource("csv");
    setTable(next);
    setMapping({ ...EMPTY_MAPPING, ...start });
    setStep("map");
  }

  // The statement is read on the server. The result is shown like a CSV: the person checks the mapping and rows.
  async function readPdf(file: File) {
    if (file.size > MAX_PDF_BYTES) return setError("That PDF is over 3.5 MB. Split the statement by date, or upload a CSV.");

    setReading(true);
    try {
      const data = new FormData();
      data.append("file", file);
      const response = await readStatementPdf(data);
      if ("error" in response) return setError(response.error);

      setAmountMode("single");
      setFileName(file.name);
      setSource("pdf");
      setTable(response.table);
      setMapping({ ...EMPTY_MAPPING, ...response.mapping });
      setStep("map");
    } catch {
      setError("The statement couldn't be read. Try again, or upload a CSV.");
    } finally {
      setReading(false);
    }
  }

  function update<K extends keyof ColumnMapping>(key: K, value: ColumnMapping[K]) {
    setMapping((m) => ({ ...m, [key]: value }));
  }

  function setAmountKind(kind: "single" | "split") {
    setAmountMode(kind);
    setMapping((m) =>
      kind === "single"
        ? { ...m, moneyOut: undefined, moneyIn: undefined }
        : { ...m, amount: undefined },
    );
  }

  function goToPreview() {
    if (!table) return;
    const mapped = mapRows(table, mapping, ctx, source);
    setResult(mapped);
    setError(undefined);
    setMessage(undefined);
    startTransition(async () => {
      const response = await previewBankImport(accountId, mapped.rows);
      if (response.error || !response.counts) {
        setError(response.error ?? "The preview failed. Try again.");
        return;
      }
      setCounts(response.counts);
      setStep("preview");
    });
  }

  function runImport() {
    if (!result || !table) return;
    setError(undefined);
    startTransition(async () => {
      const response = await commitBankImport(accountId, fileName, result.rows, mapping);
      if (response.error) return setError(response.error);
      setMessage(response.message);
      setStep("done");
    });
  }

  const money = (minor: number, code: string) => {
    const c = currencyByCode.get(code);
    return c ? formatMoney(minor, c) : `${minor} ${code}`;
  };

  return (
    <div className="flex flex-col gap-6">
      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-600" aria-label="Steps">
        {["Upload", "Map columns", "Preview", "Import"].map((label, i) => {
          const current = ["file", "map", "preview", "done"].indexOf(step);
          return (
            <li key={label} aria-current={i === current ? "step" : undefined} className={i === current ? "font-medium text-brand-800" : undefined}>
              {i + 1}. {label}
            </li>
          );
        })}
      </ol>

      {step === "file" && (
        <div className="flex flex-col gap-5 rounded-xl border border-ink-200 bg-surface p-4 sm:p-6">
          <Label text="Bank account">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
              <option value="" disabled>
                Choose an account
              </option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currencyCode})
                </option>
              ))}
            </Select>
          </Label>
          <Label
            text="Statement (CSV up to 5 MB, or PDF up to 3.5 MB)"
            hint="CSV from your bank, or a PDF statement. PDFs are read automatically — check the rows before importing."
          >
            <Input
              type="file"
              accept=".csv,text/csv,.pdf,application/pdf"
              disabled={!accountId || pending || reading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
          </Label>
          {reading && (
            <p aria-live="polite" className="text-base text-ink-700">
              Reading the statement…
            </p>
          )}
          {!accountId && <p className="text-sm text-ink-600">Choose the account first.</p>}
          <Message error={error} />
        </div>
      )}

      {step === "map" && table && (
        <div className="flex flex-col gap-5 rounded-xl border border-ink-200 bg-surface p-4 sm:p-6">
          <p className="text-base text-ink-700">
            {fileName} · {table.rows.length} rows.{" "}
            {source === "pdf"
              ? "Read from the PDF; check the columns and the preview before importing."
              : `Mapping is saved for ${account?.name} when you import.`}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <ColumnSelect label="Date" value={mapping.date} headers={headers} required onChange={(v) => update("date", v ?? "")} />
            <ColumnSelect label="Description" value={mapping.description} headers={headers} required onChange={(v) => update("description", v ?? "")} />
            <Label text="Amounts are in">
              <Select value={amountMode} onChange={(e) => setAmountKind(e.target.value as "single" | "split")}>
                <option value="single">One signed column (negative = money out)</option>
                <option value="split">Separate money-out and money-in columns</option>
              </Select>
            </Label>
            {amountMode === "single" ? (
              <ColumnSelect label="Amount" value={mapping.amount} headers={headers} required onChange={(v) => update("amount", v)} />
            ) : (
              <>
                <ColumnSelect label="Money out" value={mapping.moneyOut} headers={headers} required onChange={(v) => update("moneyOut", v)} />
                <ColumnSelect label="Money in" value={mapping.moneyIn} headers={headers} required onChange={(v) => update("moneyIn", v)} />
              </>
            )}
            <ColumnSelect label="Currency (optional)" value={mapping.currency} headers={headers} onChange={(v) => update("currency", v)} />
            <ColumnSelect label="Reference (optional)" value={mapping.reference} headers={headers} onChange={(v) => update("reference", v)} />
            <ColumnSelect label="Transaction ID (optional)" value={mapping.externalId} headers={headers} onChange={(v) => update("externalId", v)} />
            <ColumnSelect label="Counterparty (optional)" value={mapping.counterparty} headers={headers} onChange={(v) => update("counterparty", v)} />
            <Label text="Date format">
              <Select value={mapping.dateFormat} onChange={(e) => update("dateFormat", e.target.value as ColumnMapping["dateFormat"])}>
                {DATE_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </Label>
            <Label text="Decimal separator">
              <Select value={mapping.decimalSeparator} onChange={(e) => update("decimalSeparator", e.target.value as "." | ",")}>
                <option value=".">Dot (1,234.50)</option>
                <option value=",">Comma (1.234,50)</option>
              </Select>
            </Label>
          </div>
          <label className="flex min-h-11 items-center gap-3 text-base text-ink-800">
            <input type="checkbox" checked={mapping.flipSign} onChange={(e) => update("flipSign", e.target.checked)} className="size-5 accent-brand-700" />
            The bank shows money out as positive numbers (flip the sign)
          </label>

          {problems.length > 0 && (
            <ul className="flex flex-col gap-1 text-base text-red-700" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {accountCurrency === undefined && account && (
            <p className="text-base text-red-700">The account currency {account.currencyCode} is not in the currency list.</p>
          )}
          <Message error={error} />
          <div className="flex flex-wrap gap-3">
            <Btn type="button" variant="secondary" onClick={() => setStep("file")} disabled={pending}>
              Back
            </Btn>
            <Btn type="button" onClick={goToPreview} disabled={pending || problems.length > 0}>
              {pending ? "Checking…" : "Preview"}
            </Btn>
          </div>
        </div>
      )}

      {step === "preview" && result && counts && (
        <div className="flex flex-col gap-5 rounded-xl border border-ink-200 bg-surface p-4 sm:p-6">
          <dl className="grid grid-cols-3 gap-3 text-center">
            <Stat label="New" value={counts.newRows} />
            <Stat label="Already in the books" value={counts.duplicateRows} />
            <Stat label="Employee payouts" value={counts.flaggedRows} />
          </dl>

          {result.errors.length > 0 && (
            <div>
              <p className="text-base font-medium text-red-700">
                {result.errors.length} row{result.errors.length === 1 ? "" : "s"} will be skipped:
              </p>
              <ul className="mt-2 max-h-48 overflow-y-auto text-sm text-red-700">
                {result.errors.map((e) => (
                  <li key={`${e.row}-${e.reason}`}>
                    Row {e.row}: {e.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-base">
              <caption className="mb-2 text-left text-sm text-ink-600">The first {PREVIEW_ROWS} valid rows</caption>
              <thead className="border-b border-ink-200 text-sm uppercase tracking-wide text-ink-600">
                <tr>
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">Description</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {result.rows.slice(0, PREVIEW_ROWS).map((r) => (
                  <tr key={r.rowNumber}>
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-700">{r.bookedOn}</td>
                    <td className="py-2 pr-3 text-ink-900">{r.description}</td>
                    <td className="whitespace-nowrap py-2 text-right text-ink-900">
                      {r.amountMinor < 0 ? (
                        <>
                          {money(-r.amountMinor, r.currencyCode)} <span className="text-sm text-ink-600">out</span>
                        </>
                      ) : (
                        <>
                          {money(r.amountMinor, r.currencyCode)} <span className="text-sm text-ink-600">in</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Message error={error} />
          <div className="flex flex-wrap gap-3">
            <Btn type="button" variant="secondary" onClick={() => setStep("map")} disabled={pending}>
              Back to mapping
            </Btn>
            <Btn type="button" onClick={runImport} disabled={pending || counts.newRows === 0}>
              {pending ? "Importing…" : `Import ${counts.newRows} new row${counts.newRows === 1 ? "" : "s"}`}
            </Btn>
          </div>
          {counts.newRows === 0 && <p className="text-sm text-ink-600">Everything in this file is already in the books.</p>}
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col gap-4 rounded-xl border border-ink-200 bg-surface p-4 sm:p-6">
          <Message message={message} />
          <div className="flex flex-wrap gap-3">
            <a href="/expenses" className="inline-flex min-h-11 items-center rounded-lg bg-brand-700 px-4 text-base font-medium text-on-brand hover:bg-brand-800">
              Go to reconcile
            </a>
            <a href="/expenses/bank" className="inline-flex min-h-11 items-center text-base font-medium text-brand-700 hover:underline">
              Back to bank
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

function isPdf(file: File) {
  return /\.pdf$/i.test(file.name) || file.type === "application/pdf";
}

function ColumnSelect({
  label,
  value,
  headers,
  required = false,
  onChange,
}: {
  label: string;
  value: string | undefined;
  headers: string[];
  required?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  return (
    <Label text={label}>
      <Select value={value ?? ""} required={required} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{required ? "Choose a column" : "Not used"}</option>
        {headers.map((h) => (
          <option key={h} value={h}>
            {h || "(blank header)"}
          </option>
        ))}
      </Select>
    </Label>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-ink-200 p-3">
      <dt className="text-sm text-ink-600">{label}</dt>
      <dd className="text-title font-medium text-ink-900">{value}</dd>
    </div>
  );
}

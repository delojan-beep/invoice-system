// Spend reports: bills converted to the base currency and grouped by month, category and vendor.
// Pure logic, no database access, so it can be tested on its own. The queries live in spend-queries.ts.

import type { BillStatus } from "./expenses";
import { convertMinor, type CurrencyInfo } from "./money";

export type ExchangeRate = { rate_date: string; from_currency: string; rate: number };

export type RateChoice = { rate: number; rateDate: string; exact: boolean };

/** Rates are "units of base currency per 1 unit of `currency`", as stored in exchange_rates. */
export function pickRate(rates: ExchangeRate[], currency: string, billDate: string, base: string): RateChoice | null {
  if (currency === base) return { rate: 1, rateDate: billDate, exact: true };

  let exact: ExchangeRate | undefined;
  let earlier: ExchangeRate | undefined;
  let later: ExchangeRate | undefined;
  for (const r of rates) {
    if (r.from_currency !== currency || !(r.rate > 0)) continue;
    if (r.rate_date === billDate) exact = r;
    else if (r.rate_date < billDate) {
      if (!earlier || r.rate_date > earlier.rate_date) earlier = r;
    } else if (!later || r.rate_date < later.rate_date) later = r;
  }

  const pick = exact ?? earlier ?? later;
  if (!pick) return null;
  return { rate: pick.rate, rateDate: pick.rate_date, exact: pick === exact };
}

// --- Periods ----------------------------------------------------------------

export type Period = { from: string; to: string; startDate: string; endDate: string };

export const DEFAULT_PERIOD_MONTHS = 12;
export const MAX_PERIOD_MONTHS = 36;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

function isMonth(value: string | null | undefined): value is string {
  return typeof value === "string" && MONTH.test(value);
}

/** Month number since year 0, so months can be counted and shifted. */
function monthIndex(month: string) {
  const [year, m] = month.split("-").map(Number);
  return year * 12 + (m - 1);
}

function monthFromIndex(index: number) {
  const year = Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function lastDay(month: string) {
  const [year, m] = month.split("-").map(Number);
  const day = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}

/** Every "YYYY-MM" from `from` to `to`, both included. */
export function monthsInPeriod(from: string, to: string): string[] {
  const months: string[] = [];
  for (let i = monthIndex(from); i <= monthIndex(to); i++) months.push(monthFromIndex(i));
  return months;
}

/**
 * Reads the period from the URL. Missing or invalid months fall back to the last 12 months ending
 * this month. A reversed range is swapped and a range longer than 36 months keeps `to` and moves `from`.
 */
export function parsePeriod(fromParam: string | null | undefined, toParam: string | null | undefined, today: Date): Period {
  const current = monthFromIndex(today.getUTCFullYear() * 12 + today.getUTCMonth());
  let from = isMonth(fromParam) ? fromParam : monthFromIndex(monthIndex(current) - (DEFAULT_PERIOD_MONTHS - 1));
  let to = isMonth(toParam) ? toParam : current;
  if (from > to) [from, to] = [to, from];
  if (monthIndex(to) - monthIndex(from) + 1 > MAX_PERIOD_MONTHS) from = monthFromIndex(monthIndex(to) - (MAX_PERIOD_MONTHS - 1));
  return { from, to, startDate: `${from}-01`, endDate: lastDay(to) };
}

// --- Summary ----------------------------------------------------------------

export type SpendBill = {
  id: string;
  billDate: string;
  amountMinor: number;
  currencyCode: string;
  status: BillStatus;
  vendor: { id: string; name: string } | null;
  category: { id: string; name: string } | null;
};

export type SpendInput = {
  period: Pick<Period, "from" | "to" | "startDate" | "endDate">;
  base: CurrencyInfo;
  currencies: CurrencyInfo[];
  rates: ExchangeRate[];
  bills: SpendBill[];
};

export type SpendRow = {
  /** Null for "No category", "Unknown vendor" and "Everyone else". */
  id: string | null;
  name: string;
  totalMinor: number;
  billCount: number;
  /** Fraction of the converted total, 0 to 1. */
  share: number;
};

export type SpendSummary = {
  totalMinor: number;
  billCount: number;
  averageMinor: number;
  months: { month: string; totalMinor: number; billCount: number }[];
  categories: SpendRow[];
  vendors: SpendRow[];
  /** Converted bills that used a rate from another day than their bill date. */
  approximateCount: number;
  /** Bills that could not be converted. They are left out of every total above. */
  unconverted: { id: string; billDate: string; vendorName: string; amountMinor: number; currencyCode: string }[];
};

export const TOP_VENDOR_COUNT = 10;
export const NO_CATEGORY = "No category";
export const EVERYONE_ELSE = "Everyone else";
const UNKNOWN_VENDOR = "Unknown vendor";

type Group = { id: string | null; name: string; totalMinor: number; billCount: number };

function addTo(groups: Map<string, Group>, key: string, group: Omit<Group, "totalMinor" | "billCount">, amount: number) {
  const existing = groups.get(key) ?? { ...group, totalMinor: 0, billCount: 0 };
  existing.totalMinor += amount;
  existing.billCount += 1;
  groups.set(key, existing);
}

function toRows(groups: Group[], total: number): SpendRow[] {
  return groups.map((g) => ({ ...g, share: total > 0 ? g.totalMinor / total : 0 }));
}

export function summariseSpend(input: SpendInput): SpendSummary {
  const { period, base } = input;
  const currencyByCode = new Map(input.currencies.map((c) => [c.code, c]));
  const ratesByCurrency = new Map<string, ExchangeRate[]>();
  for (const r of input.rates) {
    const list = ratesByCurrency.get(r.from_currency) ?? [];
    list.push(r);
    ratesByCurrency.set(r.from_currency, list);
  }

  const months = new Map(monthsInPeriod(period.from, period.to).map((m) => [m, { month: m, totalMinor: 0, billCount: 0 }]));
  const categories = new Map<string, Group>();
  const vendors = new Map<string, Group>();
  const unconverted: SpendSummary["unconverted"] = [];
  let totalMinor = 0;
  let billCount = 0;
  let approximateCount = 0;

  for (const bill of input.bills) {
    if (bill.status === "void") continue;
    if (bill.billDate < period.startDate || bill.billDate > period.endDate) continue;

    const currency = currencyByCode.get(bill.currencyCode);
    const choice = currency
      ? pickRate(ratesByCurrency.get(bill.currencyCode) ?? [], bill.currencyCode, bill.billDate, base.code)
      : null;
    const converted =
      currency && choice
        ? convertMinor(bill.amountMinor, currency, base, { [currency.code]: choice.rate, [base.code]: 1 })
        : null;

    if (converted === null || !choice) {
      unconverted.push({
        id: bill.id,
        billDate: bill.billDate,
        vendorName: bill.vendor?.name ?? UNKNOWN_VENDOR,
        amountMinor: bill.amountMinor,
        currencyCode: bill.currencyCode,
      });
      continue;
    }

    totalMinor += converted;
    billCount += 1;
    if (!choice.exact) approximateCount += 1;

    const month = months.get(bill.billDate.slice(0, 7));
    if (month) {
      month.totalMinor += converted;
      month.billCount += 1;
    }

    const category = bill.category;
    addTo(categories, category ? category.id : "none", { id: category?.id ?? null, name: category?.name ?? NO_CATEGORY }, converted);
    const vendor = bill.vendor;
    addTo(vendors, vendor ? vendor.id : "unknown", { id: vendor?.id ?? null, name: vendor?.name ?? UNKNOWN_VENDOR }, converted);
  }

  const byTotal = (a: Group, b: Group) => b.totalMinor - a.totalMinor || a.name.localeCompare(b.name);
  const categoryRows = [...categories.values()].sort(byTotal);
  const vendorGroups = [...vendors.values()].sort(byTotal);
  const topVendors = vendorGroups.slice(0, TOP_VENDOR_COUNT);
  const rest = vendorGroups.slice(TOP_VENDOR_COUNT);
  if (rest.length > 0) {
    topVendors.push({
      id: null,
      name: EVERYONE_ELSE,
      totalMinor: rest.reduce((sum, g) => sum + g.totalMinor, 0),
      billCount: rest.reduce((sum, g) => sum + g.billCount, 0),
    });
  }

  return {
    totalMinor,
    billCount,
    averageMinor: Math.round(totalMinor / months.size),
    months: [...months.values()],
    categories: toRows(categoryRows, totalMinor),
    vendors: toRows(topVendors, totalMinor),
    approximateCount,
    unconverted: unconverted.sort((a, b) => b.billDate.localeCompare(a.billDate) || a.id.localeCompare(b.id)),
  };
}

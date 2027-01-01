// Spend reports: bills and bank charges converted to the base currency and grouped by month, category and vendor.
// Pure logic, no database access, so it can be tested on its own. The queries live in spend-queries.ts.

import { EMPLOYEE_PAYOUT_REASON } from "./bank-import/payout";
import { BANK_FEE_REASON, TRANSFER_REASON, type BillStatus } from "./expenses";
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

// --- Bank charges -----------------------------------------------------------

/** A bank row as Spend needs it. amountMinor is signed: negative is money out. */
export type ChargeInput = { amountMinor: number; noBillReason: string | null; paymentId: string | null };

export type ChargeClass =
  | { kind: "money_in" }
  | { kind: "employee_payout" }
  | { kind: "transfer" }
  | { kind: "bank_fee"; amountMinor: number }
  | { kind: "other"; amountMinor: number }
  | { kind: "unexplained"; remainingMinor: number }
  | { kind: "matched" };

/**
 * Sorts one bank row for Spend and the cash flow page. Money in is never spend. For money out,
 * `matchedMinor` is the part already allocated to bills, in the row's own currency. Amounts in the
 * result are positive (money out as a positive number). Reason rules apply first: the database never
 * lets a charge with a reason also have matches.
 */
export function classifyCharge(row: ChargeInput, matchedMinor: number): ChargeClass {
  if (row.amountMinor >= 0) return { kind: "money_in" };
  const amountMinor = -row.amountMinor;
  if (row.paymentId !== null || row.noBillReason === EMPLOYEE_PAYOUT_REASON) return { kind: "employee_payout" };
  if (row.noBillReason === TRANSFER_REASON) return { kind: "transfer" };
  if (row.noBillReason === BANK_FEE_REASON) return { kind: "bank_fee", amountMinor };
  if (row.noBillReason !== null) return { kind: "other", amountMinor };
  const remainingMinor = amountMinor - matchedMinor;
  return remainingMinor > 0 ? { kind: "unexplained", remainingMinor } : { kind: "matched" };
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
  project: { id: string; name: string } | null;
};

/** A money-out bank row with the amount already matched to bills (in its own currency). */
export type SpendCharge = ChargeInput & {
  id: string;
  bookedOn: string;
  description: string;
  /** Signed, as stored: negative is money out. */
  amountMinor: number;
  currencyCode: string;
  matchedMinor: number;
};

export type SpendInput = {
  period: Pick<Period, "from" | "to" | "startDate" | "endDate">;
  base: CurrencyInfo;
  currencies: CurrencyInfo[];
  rates: ExchangeRate[];
  bills: SpendBill[];
  charges: SpendCharge[];
  /** Every expense category, so "Bank fees" and "Other" can merge with the existing rows. */
  categories: { id: string; name: string }[];
};

export type SpendRow = {
  /** Null for "No category", "Unknown vendor", "Everyone else", "Charges without a bill" and categories not in the table. */
  id: string | null;
  name: string;
  totalMinor: number;
  /** Bills and bank charges counted in this row. */
  itemCount: number;
  /** Fraction of the converted total, 0 to 1. */
  share: number;
};

export type ProjectRowKind = "project" | "no_project" | "charges_without_bill";

export type ProjectRow = SpendRow & {
  /** Which row this is. The id cannot tell them apart, because a project can be named "No project". */
  kind: ProjectRowKind;
  /** Latest bill date counted in this row. Null for the charges row. */
  latestBillDate: string | null;
};

export type SpendUnconverted =
  | { kind: "bill"; id: string; billDate: string; vendorName: string; amountMinor: number; currencyCode: string }
  | { kind: "charge"; id: string; bookedOn: string; description: string; amountMinor: number; currencyCode: string };

export type SpendSummary = {
  totalMinor: number;
  itemCount: number;
  averageMinor: number;
  months: { month: string; totalMinor: number; itemCount: number }[];
  categories: SpendRow[];
  vendors: SpendRow[];
  /**
   * Cost by project: every project with a bill in the period, then "No project" for bills without one,
   * then "Charges without a bill" last. The rows add up to totalMinor.
   */
  projects: ProjectRow[];
  /** Converted items that used a rate from another day than their date. */
  approximateCount: number;
  /** Money-out charges with no bill, no reason and no match. Left out of every total above. */
  unexplained: {
    count: number;
    /** Converted to the base currency. Charges without a rate are not in it. */
    totalMinor: number;
    /** Charges in `count` whose currency has no rate. */
    unconvertedCount: number;
  };
  /** Items that could not be converted. They are left out of every total above. */
  unconverted: SpendUnconverted[];
};

export const TOP_VENDOR_COUNT = 10;
export const NO_CATEGORY = "No category";
export const EVERYONE_ELSE = "Everyone else";
export const CHARGES_WITHOUT_BILL = "Charges without a bill";
export const BANK_FEES_CATEGORY = "Bank fees";
export const OTHER_CATEGORY = "Other";
export const NO_PROJECT = "No project";
const UNKNOWN_VENDOR = "Unknown vendor";

type Group = { id: string | null; name: string; totalMinor: number; itemCount: number };
type ProjectGroup = Group & { kind: ProjectRowKind; latestBillDate: string | null };

/** Category names are matched trimmed and case-insensitively. */
const nameKey = (name: string) => name.trim().toLowerCase();

function addTo(groups: Map<string, Group>, key: string, group: Omit<Group, "totalMinor" | "itemCount">, amount: number) {
  const existing = groups.get(key) ?? { ...group, totalMinor: 0, itemCount: 0 };
  existing.totalMinor += amount;
  existing.itemCount += 1;
  groups.set(key, existing);
}

function toRows<T extends Group>(groups: T[], total: number): (T & { share: number })[] {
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
  const categoryByName = new Map<string, { id: string; name: string }>();
  for (const c of input.categories) {
    if (!categoryByName.has(nameKey(c.name))) categoryByName.set(nameKey(c.name), c);
  }

  /** Converts an amount with the rate for its date, or null when the currency has no rate. */
  const convertAt = (amountMinor: number, currencyCode: string, date: string) => {
    const currency = currencyByCode.get(currencyCode);
    if (!currency) return null;
    const choice = pickRate(ratesByCurrency.get(currencyCode) ?? [], currencyCode, date, base.code);
    if (!choice) return null;
    const minor = convertMinor(amountMinor, currency, base, { [currency.code]: choice.rate, [base.code]: 1 });
    return minor === null ? null : { minor, exact: choice.exact };
  };

  const months = new Map(monthsInPeriod(period.from, period.to).map((m) => [m, { month: m, totalMinor: 0, itemCount: 0 }]));
  const categories = new Map<string, Group>();
  const vendors = new Map<string, Group>();
  const projects = new Map<string, ProjectGroup>();
  const chargesWithoutBill: Group = { id: null, name: CHARGES_WITHOUT_BILL, totalMinor: 0, itemCount: 0 };
  const unconverted: SpendUnconverted[] = [];
  const unexplained = { count: 0, totalMinor: 0, unconvertedCount: 0 };
  let totalMinor = 0;
  let itemCount = 0;
  let approximateCount = 0;

  const count = (date: string, minor: number, exact: boolean) => {
    totalMinor += minor;
    itemCount += 1;
    if (!exact) approximateCount += 1;
    const month = months.get(date.slice(0, 7));
    if (month) {
      month.totalMinor += minor;
      month.itemCount += 1;
    }
  };

  for (const bill of input.bills) {
    if (bill.status === "void") continue;
    if (bill.billDate < period.startDate || bill.billDate > period.endDate) continue;

    const converted = convertAt(bill.amountMinor, bill.currencyCode, bill.billDate);
    if (!converted) {
      unconverted.push({
        kind: "bill",
        id: bill.id,
        billDate: bill.billDate,
        vendorName: bill.vendor?.name ?? UNKNOWN_VENDOR,
        amountMinor: bill.amountMinor,
        currencyCode: bill.currencyCode,
      });
      continue;
    }

    count(bill.billDate, converted.minor, converted.exact);

    const category = bill.category;
    addTo(categories, category ? category.id : "none", { id: category?.id ?? null, name: category?.name ?? NO_CATEGORY }, converted.minor);
    const vendor = bill.vendor;
    addTo(vendors, vendor ? vendor.id : "unknown", { id: vendor?.id ?? null, name: vendor?.name ?? UNKNOWN_VENDOR }, converted.minor);

    const project = bill.project;
    const projectKey = project ? `project:${project.id}` : "no_project";
    const projectGroup: ProjectGroup = projects.get(projectKey) ?? {
      id: project?.id ?? null,
      name: project?.name ?? NO_PROJECT,
      kind: project ? "project" : "no_project",
      totalMinor: 0,
      itemCount: 0,
      latestBillDate: null,
    };
    projectGroup.totalMinor += converted.minor;
    projectGroup.itemCount += 1;
    if (projectGroup.latestBillDate === null || bill.billDate > projectGroup.latestBillDate) {
      projectGroup.latestBillDate = bill.billDate;
    }
    projects.set(projectKey, projectGroup);
  }

  for (const charge of input.charges) {
    if (charge.bookedOn < period.startDate || charge.bookedOn > period.endDate) continue;

    const kind = classifyCharge(charge, charge.matchedMinor);
    if (kind.kind === "unexplained") {
      unexplained.count += 1;
      const converted = convertAt(kind.remainingMinor, charge.currencyCode, charge.bookedOn);
      if (converted) unexplained.totalMinor += converted.minor;
      else unexplained.unconvertedCount += 1;
      continue;
    }
    if (kind.kind !== "bank_fee" && kind.kind !== "other") continue;

    const label = kind.kind === "bank_fee" ? BANK_FEES_CATEGORY : OTHER_CATEGORY;
    const converted = convertAt(kind.amountMinor, charge.currencyCode, charge.bookedOn);
    if (!converted) {
      unconverted.push({
        kind: "charge",
        id: charge.id,
        bookedOn: charge.bookedOn,
        description: charge.description,
        amountMinor: kind.amountMinor,
        currencyCode: charge.currencyCode,
      });
      continue;
    }

    count(charge.bookedOn, converted.minor, converted.exact);
    chargesWithoutBill.totalMinor += converted.minor;
    chargesWithoutBill.itemCount += 1;

    // Merges with the existing category of the same name, so it shows as one row with its bills.
    const category = categoryByName.get(nameKey(label));
    addTo(
      categories,
      category ? category.id : `name:${nameKey(label)}`,
      { id: category?.id ?? null, name: category?.name ?? label },
      converted.minor,
    );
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
      itemCount: rest.reduce((sum, g) => sum + g.itemCount, 0),
    });
  }
  // Always its own row, last, outside the top 10 and outside "Everyone else".
  if (chargesWithoutBill.itemCount > 0) topVendors.push(chargesWithoutBill);

  // Projects: real projects by total, then "No project", then the charges row, so the rows add up to the total.
  const projectRows: ProjectGroup[] = [...projects.values()].filter((g) => g.kind === "project").sort(byTotal);
  const noProject = projects.get("no_project");
  if (noProject) projectRows.push(noProject);
  if (chargesWithoutBill.itemCount > 0) {
    projectRows.push({
      id: null,
      name: CHARGES_WITHOUT_BILL,
      kind: "charges_without_bill",
      totalMinor: chargesWithoutBill.totalMinor,
      itemCount: chargesWithoutBill.itemCount,
      latestBillDate: null,
    });
  }

  const unconvertedDate = (u: SpendUnconverted) => (u.kind === "bill" ? u.billDate : u.bookedOn);

  return {
    totalMinor,
    itemCount,
    averageMinor: Math.round(totalMinor / months.size),
    months: [...months.values()],
    categories: toRows(categoryRows, totalMinor),
    vendors: toRows(topVendors, totalMinor),
    projects: toRows(projectRows, totalMinor),
    approximateCount,
    unexplained,
    unconverted: unconverted.sort((a, b) => unconvertedDate(b).localeCompare(unconvertedDate(a)) || a.id.localeCompare(b.id)),
  };
}

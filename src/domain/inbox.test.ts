import { describe, expect, it } from "vitest";
import { findDuplicateBill, INBOX_PATH_PATTERN, inboxFilePath, matchVendor, normaliseName } from "./inbox";

const UUID = "3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b";

const VENDORS = [
  { id: "v-telnyx", name: "Telnyx", aliases: ["TELNYX LLC", "TLNX*BILLING"] },
  { id: "v-meta", name: "Meta Platforms, Inc.", aliases: [] },
  { id: "v-aws", name: "Amazon Web Services", aliases: ["AMZN WEB SERVICES"] },
];

describe("normaliseName", () => {
  it("ignores case, accents and punctuation", () => {
    expect(normaliseName("  Telnyx,  Inc. ")).toBe("telnyx inc");
    expect(normaliseName("Café Ltd.")).toBe("cafe ltd");
  });
});

describe("matchVendor", () => {
  it("matches the vendor name regardless of case and punctuation", () => {
    expect(matchVendor("TELNYX", VENDORS)?.id).toBe("v-telnyx");
    expect(matchVendor("Meta Platforms Inc", VENDORS)?.id).toBe("v-meta");
  });

  it("matches an alias seen on a bill or statement", () => {
    expect(matchVendor("TLNX*BILLING", VENDORS)?.id).toBe("v-telnyx");
    expect(matchVendor("TLNX billing", VENDORS)?.id).toBe("v-telnyx");
    expect(matchVendor("amzn web services", VENDORS)?.id).toBe("v-aws");
  });

  it("ignores company-form words at the end of the name", () => {
    expect(matchVendor("Telnyx Inc", VENDORS)?.id).toBe("v-telnyx");
    expect(matchVendor("Telnyx, LLC", VENDORS)?.id).toBe("v-telnyx");
    expect(matchVendor("Meta Platforms Ireland Ltd", VENDORS)).toBeNull();
    expect(matchVendor("Meta Platforms", VENDORS)?.id).toBe("v-meta");
  });

  it("returns null when nothing matches, or no name was read", () => {
    expect(matchVendor("Unknown Supplier", VENDORS)).toBeNull();
    expect(matchVendor(null, VENDORS)).toBeNull();
    expect(matchVendor("  ", VENDORS)).toBeNull();
  });
});

describe("findDuplicateBill", () => {
  const bills = [
    { id: "b1", vendor_id: "v-telnyx", reference: "INV-88213", amount_minor: 41280, currency_code: "CAD", status: "paid" },
  ];
  const candidate = { vendorId: "v-telnyx", reference: "inv 88213", amountMinor: 41280, currencyCode: "CAD" };

  it("warns about a bill with the same vendor, reference and amount", () => {
    expect(findDuplicateBill(candidate, bills)?.id).toBe("b1");
  });

  it("ignores void bills", () => {
    expect(findDuplicateBill(candidate, [{ ...bills[0], status: "void" }])).toBeNull();
  });

  it("needs the same amount, currency, vendor and reference", () => {
    expect(findDuplicateBill({ ...candidate, amountMinor: 41281 }, bills)).toBeNull();
    expect(findDuplicateBill({ ...candidate, currencyCode: "USD" }, bills)).toBeNull();
    expect(findDuplicateBill({ ...candidate, vendorId: "v-meta" }, bills)).toBeNull();
    expect(findDuplicateBill({ ...candidate, reference: "INV-99999" }, bills)).toBeNull();
  });

  it("compares nothing when the bill has no reference", () => {
    expect(findDuplicateBill({ ...candidate, reference: null }, bills)).toBeNull();
    expect(findDuplicateBill(candidate, [{ ...bills[0], reference: null }])).toBeNull();
  });
});

describe("inboxFilePath", () => {
  it("builds a path under inbox/ that the server accepts", () => {
    const path = inboxFilePath("Telnyx invoice (Nov).pdf", UUID);
    expect(path).toBe(`inbox/${UUID}-Telnyx_invoice_Nov_.pdf`);
    expect(INBOX_PATH_PATTERN.test(path)).toBe(true);
  });

  it("rejects paths that step out of inbox/ or use folders", () => {
    expect(INBOX_PATH_PATTERN.test(`inbox/../${UUID}-x.pdf`)).toBe(false);
    expect(INBOX_PATH_PATTERN.test(`${UUID}/x.pdf`)).toBe(false);
    expect(INBOX_PATH_PATTERN.test(`inbox/${UUID}-a/b.pdf`)).toBe(false);
  });
});

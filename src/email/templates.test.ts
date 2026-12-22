import { describe, expect, it } from "vitest";
import { dailySummary, missingBills, escapeHtml, invitation, monthlySummary, statusUpdate, twoFactorReset, withNote, type InvoiceRow } from "./templates";

describe("twoFactorReset", () => {
  const email = twoFactorReset({ name: "<Jude>", adminName: "<Sam>", signInLink: "http://localhost:3000/login" });

  it("names who reset it and links to sign-in, with names escaped", () => {
    expect(email.subject).toBe("Your two-factor sign-in was reset");
    expect(email.html).toContain("&lt;Sam&gt; reset your two-factor sign-in");
    expect(email.html).toContain("Hi &lt;Jude&gt;");
    expect(email.html).not.toContain("<Sam>");
    expect(email.html).toContain("http://localhost:3000/login");
  });

  it("tells them what to do if they didn't ask for it", () => {
    expect(email.text).toContain("If you didn't ask for this, contact <Sam> straight away.");
  });
});

const row = (over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  employee: "Nimal Perera",
  number: "QN-E014-2026-10-001",
  month: "October 2026",
  total: "Rs 250,000.00",
  currency: "LKR",
  status: "Submitted",
  date: "Nov 7, 2026",
  link: "http://localhost:3000/invoices/abc",
  ...over,
});

describe("invitation", () => {
  const input = { name: "<Nimal>", link: "http://localhost:3000/auth/confirm?token_hash=abc&type=magiclink", signInLink: "http://localhost:3000/login" };

  it("carries the link and escapes the name", () => {
    const mail = invitation({ ...input, google: false });
    expect(mail.html).toContain("token_hash=abc&amp;type=magiclink");
    expect(mail.text).toContain(input.link);
    expect(mail.html).toContain("&lt;Nimal&gt;");
    expect(mail.html).not.toContain("Continue with Google");
  });

  it("mentions Google only when it is on", () => {
    expect(invitation({ ...input, google: true }).html).toContain("Continue with Google");
    expect(invitation({ ...input, google: true }).text).toContain("Continue with Google");
  });
});

describe("escapeHtml", () => {
  it("escapes markup", () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)">&'`)).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;");
  });
});

describe("statusUpdate", () => {
  it("quotes the CEO's rejection comment, escaped", () => {
    const email = statusUpdate({
      employeeName: "Nimal",
      month: "October 2026",
      number: "QN-E014-2026-10-001",
      total: "Rs 250,000.00",
      event: "rejected",
      comment: "Add <b>receipts</b>",
      link: "http://x/employee/invoices/1",
    });
    expect(email.subject).toBe("Changes needed: your October 2026 invoice");
    expect(email.html).toContain("Add &lt;b&gt;receipts&lt;/b&gt;");
    expect(email.html).not.toContain("<b>receipts</b>");
    expect(email.text).toContain('"Add <b>receipts</b>"');
  });

  it("names approval and payment", () => {
    const base = { employeeName: "N", month: "October 2026", number: "N1", total: "$ 1.00", link: "l" };
    expect(statusUpdate({ ...base, event: "approved" }).subject).toBe("Approved: your October 2026 invoice");
    expect(statusUpdate({ ...base, event: "paid" }).subject).toBe("Paid: your October 2026 invoice");
  });
});

describe("dailySummary", () => {
  it("puts overdue first, then waiting, then approved, and leads the subject with overdue", () => {
    const email = dailySummary({
      recipientName: "Casey",
      overdue: [row({ employee: "Late One", status: "Overdue" })],
      waiting: [row({ employee: "Waiting Two" })],
      toPay: [row({ employee: "Approved Three", status: "Approved" })],
      fields: ["number", "date", "total"],
      link: "http://x/approver",
    });
    expect(email.subject).toBe("1 overdue · 3 invoices not yet paid");
    const html = email.html;
    expect(html.indexOf("Late One")).toBeLessThan(html.indexOf("Waiting Two"));
    expect(html.indexOf("Waiting Two")).toBeLessThan(html.indexOf("Approved Three"));
  });

  it("shows only the fields chosen in settings", () => {
    const email = dailySummary({ recipientName: "C", overdue: [], waiting: [row()], toPay: [], fields: ["number"], link: "l" });
    expect(email.html).toContain("QN-E014-2026-10-001");
    expect(email.html).not.toContain("Rs 250,000.00");
    expect(email.subject).toBe("1 invoice not yet paid");
  });
});

describe("withNote", () => {
  const base = statusUpdate({ employeeName: "N", month: "October 2026", number: "N1", total: "$ 1.00", event: "approved", link: "l" });

  it("adds the admin's note under the heading, escaped, and at the top of the text", () => {
    const email = withNote(base, "Payday is the 25th <b>sharp</b>");
    expect(email.html).toMatch(/<\/h1>\n<p[^>]*>Payday is the 25th &lt;b&gt;sharp&lt;\/b&gt;<\/p>/);
    expect(email.text.startsWith("Payday is the 25th <b>sharp</b>\n\n")).toBe(true);
    expect(email.subject).toBe(base.subject);
  });

  it("changes nothing when there is no note", () => {
    expect(withNote(base, "")).toEqual(base);
    expect(withNote(base, undefined)).toEqual(base);
  });
});

describe("monthlySummary", () => {
  it("highlights invoices still waiting for approval or payment", () => {
    const email = monthlySummary({
      recipientName: "Alex",
      month: "October 2026",
      rows: [row({ status: "Paid" }), row({ number: "QN-E015-2026-10-001", status: "Approved" })],
      link: "l",
    });
    expect(email.subject).toBe("Monthly invoice summary: October 2026");
    expect(email.html).toContain("1 still waiting for approval or payment.");
  });
});

describe("missingBills", () => {
  const base = {
    recipientName: "Casey",
    vendors: [{ name: "Telnyx", windowLabel: "November 2026" }],
    charges: [{ date: "Dec 1, 2026", description: "Wise <b>&</b> Co", amount: "CA$ 50.00" }],
    link: "http://x/expenses",
  };

  it("counts both parts in the subject, with singular and plural right", () => {
    expect(missingBills(base).subject).toBe("Missing bills: 1 vendor, 1 charge");
    expect(
      missingBills({ ...base, vendors: [base.vendors[0], base.vendors[0]], charges: [...base.charges, ...base.charges] }).subject,
    ).toBe("Missing bills: 2 vendors, 2 charges");
  });

  it("omits a part that is empty from the subject and the body", () => {
    const onlyCharges = missingBills({ ...base, vendors: [] });
    expect(onlyCharges.subject).toBe("Missing bills: 1 charge");
    expect(onlyCharges.html).not.toContain("Expected bills missing");
    expect(onlyCharges.text).not.toContain("Expected bills missing");

    const onlyVendors = missingBills({ ...base, charges: [] });
    expect(onlyVendors.subject).toBe("Missing bills: 1 vendor");
    expect(onlyVendors.html).not.toContain("Bank charges without a bill");
  });

  it("lists each vendor with the period its bill is missing from", () => {
    const email = missingBills({
      ...base,
      vendors: [
        { name: "Telnyx", windowLabel: "November 2026" },
        { name: "Domain", windowLabel: "Dec 2025 – Nov 2026" },
      ],
    });
    expect(email.html).toContain("Expected bills missing (2)");
    expect(email.html).toContain("Telnyx — no bill dated in November 2026");
    expect(email.html).toContain("Domain — no bill dated in Dec 2025 – Nov 2026");
    expect(email.html).toContain("Bank charges without a bill (1)");
    expect(email.text).toContain("- Telnyx — no bill dated in November 2026\n- Domain — no bill dated in Dec 2025 – Nov 2026");
    expect(email.text).toContain("- Dec 1, 2026 · Wise <b>&</b> Co · CA$ 50.00");
  });

  it("escapes vendor names and charge descriptions and links to Reconcile", () => {
    const email = missingBills({ ...base, vendors: [{ name: "<b>Ven & Co</b>", windowLabel: "November 2026" }] });
    expect(email.html).toContain("&lt;b&gt;Ven &amp; Co&lt;/b&gt;");
    expect(email.html).not.toContain("<b>Ven");
    expect(email.html).toContain("Wise &lt;b&gt;&amp;&lt;/b&gt; Co");
    expect(email.html).toContain('href="http://x/expenses"');
    expect(email.text).toContain("Open Reconcile: http://x/expenses");
  });
});

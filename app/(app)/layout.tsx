import Link from "next/link";
import { rolePath, ROLES, type AppRole } from "@/src/auth/access";
import { requireAccess } from "@/src/auth/dal";
import { AccountMenu } from "@/src/ui/account-menu";
import { NavLink } from "@/src/ui/nav-link";
import { ThemeToggle } from "@/src/ui/theme-toggle";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

const ROLE_LABELS: Record<AppRole, string> = {
  employee: "My invoices",
  approver: "Approvals",
  accounts: "Accounts",
  admin: "Admin",
};

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const viewer = await requireAccess();
  const areas = ROLES.filter((r) => viewer.roles.includes(r));
  // Expenses (bills, bank, reconciliation) is for accounts and admin only.
  const showExpenses = viewer.roles.includes("accounts") || viewer.roles.includes("admin");
  const links = [
    ...areas.map((role) => ({ href: rolePath(role), label: ROLE_LABELS[role] })),
    ...(showExpenses ? [{ href: "/expenses", label: "Expenses" }] : []),
  ];

  return (
    <div className="flex min-h-screen flex-col bg-ink-50 text-ink-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-base focus:font-medium focus:text-brand-800 focus:shadow"
      >
        Skip to main content
      </a>
      <header className="border-b border-ink-200 bg-surface">
        {/* One row (56px) from sm up. Below sm the tabs drop to a second, scrollable row. */}
        <div className="mx-auto flex max-w-5xl flex-wrap items-stretch px-4">
          <Link href="/" className="inline-flex h-14 items-center text-base font-semibold text-brand-900">
            Invoices
          </Link>
          {links.length > 1 && (
            <nav
              aria-label="Main"
              className="-mb-px order-last flex w-full gap-4 overflow-x-auto whitespace-nowrap [scrollbar-width:none] sm:order-none sm:ml-8 sm:w-auto"
            >
              {links.map((link) => (
                <NavLink key={link.href} href={link.href}>
                  {link.label}
                </NavLink>
              ))}
            </nav>
          )}
          <div className="ml-auto flex h-14 items-center gap-1">
            <ThemeToggle />
            <AccountMenu name={viewer.name} email={viewer.email} />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 focus:outline-none sm:py-8">
        {children}
      </main>
    </div>
  );
}

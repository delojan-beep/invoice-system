import { requireAccess } from "@/src/auth/dal";
import { NavLink } from "@/src/ui/nav-link";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

// Expenses is for accounts and admin. Everyone else is sent away before anything renders.
export default async function ExpensesLayout({ children }: LayoutProps<"/expenses">) {
  await requireAccess(["accounts", "admin"]);

  return (
    <div className="flex flex-col gap-6">
      {/* Wraps onto a second row on narrow screens, so every section stays visible without sideways scrolling. */}
      <nav aria-label="Expenses" className="-mt-2 flex flex-wrap gap-x-4 border-b border-ink-200">
        <NavLink href="/expenses" exact>
          Reconcile
        </NavLink>
        <NavLink href="/expenses/inbox">Inbox</NavLink>
        <NavLink href="/expenses/bills">Bills</NavLink>
        <NavLink href="/expenses/spend">Spend</NavLink>
        <NavLink href="/expenses/projects">Projects</NavLink>
        <NavLink href="/expenses/cash-flow">Cash flow</NavLink>
        <NavLink href="/expenses/vendors">Vendors</NavLink>
        <NavLink href="/expenses/bank">Bank</NavLink>
        <NavLink href="/expenses/export">Export</NavLink>
      </nav>
      {children}
    </div>
  );
}

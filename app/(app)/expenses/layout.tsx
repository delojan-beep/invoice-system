import { requireAccess } from "@/src/auth/dal";
import { NavLink } from "@/src/ui/nav-link";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

// Expenses is for accounts and admin. Everyone else is sent away before anything renders.
export default async function ExpensesLayout({ children }: LayoutProps<"/expenses">) {
  await requireAccess(["accounts", "admin"]);

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label="Expenses" className="-mt-2 flex gap-4 overflow-x-auto whitespace-nowrap border-b border-ink-200 [scrollbar-width:none]">
        <NavLink href="/expenses" exact>
          Reconcile
        </NavLink>
        <NavLink href="/expenses/inbox">Inbox</NavLink>
        <NavLink href="/expenses/bills">Bills</NavLink>
        <NavLink href="/expenses/spend">Spend</NavLink>
        <NavLink href="/expenses/vendors">Vendors</NavLink>
        <NavLink href="/expenses/bank">Bank</NavLink>
        <NavLink href="/expenses/export">Export</NavLink>
      </nav>
      {children}
    </div>
  );
}

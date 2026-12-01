"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

// Two letters from the name (first and last word), or one from the email when there is no name.
function initialsOf(name: string, email: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const first = words[0][0];
    const last = words.length > 1 ? words[words.length - 1][0] : "";
    return `${first}${last}`.toUpperCase();
  }
  return (email.trim()[0] ?? "?").toUpperCase();
}

const ITEM =
  "flex min-h-11 w-full items-center gap-3 px-4 text-base text-ink-800 transition-colors duration-150 hover:bg-ink-100 hover:text-ink-900";

/**
 * Account button that opens a small panel with the person's name, email, password
 * change and sign out. A disclosure, not a menu: Tab moves through the items as usual.
 */
export function AccountMenu({ name, email }: { name: string; email: string }) {
  // Remembers the path it was opened on, so any route change closes it without an effect.
  const pathname = usePathname();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;

  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const label = name || email;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpenPath(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close(returnFocus: boolean) {
    setOpenPath(null);
    if (returnFocus) buttonRef.current?.focus();
  }

  return (
    <div
      ref={rootRef}
      className="relative"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          close(true);
        }
      }}
      onBlur={(event) => {
        // Focus moved to an element outside the component. A click on plain space gives no focus target, so it is left to the pointerdown check.
        const next = event.relatedTarget as Node | null;
        if (open && next && !rootRef.current?.contains(next)) close(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`Account: ${label}`}
        onClick={() => setOpenPath(open ? null : pathname)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full pl-1 pr-2 text-ink-700 transition-colors duration-150 hover:bg-ink-100 hover:text-ink-900"
      >
        <span
          aria-hidden="true"
          className="flex size-8 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-800"
        >
          {initialsOf(name, email)}
        </span>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
          {/* Lucide "chevron-down". */}
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          id={panelId}
          className="absolute right-0 top-full z-40 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-ink-200 bg-surface py-1 shadow-lg"
        >
          <div className="px-4 py-2">
            {name && <p className="truncate font-medium text-ink-900">{name}</p>}
            {email && <p className="break-all text-sm text-ink-600">{email}</p>}
          </div>
          <div className="my-1 border-t border-ink-200" />
          <Link href="/set-password" onClick={() => close(false)} className={ITEM}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
              {/* Lucide "lock". */}
              <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            Change password
          </Link>
          <form action="/auth/signout" method="post">
            <button type="submit" className={ITEM}>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                {/* Lucide "log-out". */}
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" x2="9" y1="12" y2="12" />
              </svg>
              Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

export const ROLES = ["employee", "approver", "accounts", "admin"] as const;
export type AppRole = (typeof ROLES)[number];

// Roles that can see other people's invoices; they must sign in with two-factor.
export const PRIVILEGED_ROLES: readonly AppRole[] = ["approver", "accounts", "admin"];

export type ViewerState = {
  signedIn: boolean;
  active: boolean;
  roles: readonly AppRole[];
  aal: "aal1" | "aal2";
  hasVerifiedFactor: boolean;
  needsPassword: boolean;
};

export type AccessDecision = "ok" | "login" | "inactive" | "enroll-mfa" | "verify-mfa" | "set-password" | "forbidden";

export function needsTwoFactor(roles: readonly AppRole[]) {
  return roles.some((r) => PRIVILEGED_ROLES.includes(r));
}

/**
 * Whether an admin may clear this person's authenticator. Never their own: that
 * would let a stolen admin session remove the admin's own protection.
 */
export function canResetTwoFactor(person: { hasFactor: boolean; isSelf: boolean; active: boolean }) {
  return person.hasFactor && !person.isSelf && person.active;
}

/**
 * People who arrived by email link haven't chosen a password yet. Signing in
 * with a password or Google shows they don't need this prompt.
 */
export function needsPasswordSetup(claims: { amr?: unknown; user_metadata?: unknown }) {
  if ((claims.user_metadata as { password_set?: boolean } | undefined)?.password_set) return false;
  const methods = (Array.isArray(claims.amr) ? claims.amr : []).map((m) =>
    typeof m === "string" ? m : (m as { method?: string })?.method,
  );
  return methods.length > 0 && !methods.includes("password") && !methods.includes("oauth");
}

/**
 * Decides whether a viewer may open a page. `anyOf` lists the roles that may
 * open it; an empty list means any active user.
 */
export function decideAccess(viewer: ViewerState, anyOf: readonly AppRole[] = []): AccessDecision {
  if (!viewer.signedIn) return "login";
  if (!viewer.active || viewer.roles.length === 0) return "inactive";

  if (needsTwoFactor(viewer.roles) && viewer.aal !== "aal2") {
    return viewer.hasVerifiedFactor ? "verify-mfa" : "enroll-mfa";
  }

  // After two-factor: Auth refuses a password change from a session that still owes it.
  if (viewer.needsPassword) return "set-password";

  if (anyOf.length > 0 && !anyOf.some((r) => viewer.roles.includes(r))) return "forbidden";
  return "ok";
}

const HOME_BY_ROLE: Record<AppRole, string> = {
  approver: "/approver",
  accounts: "/accounts",
  admin: "/admin",
  employee: "/employee",
};

// Where a viewer lands after sign-in: the first role in this order.
export function homePath(roles: readonly AppRole[]) {
  const order: AppRole[] = ["approver", "accounts", "admin", "employee"];
  const role = order.find((r) => roles.includes(r));
  return role ? HOME_BY_ROLE[role] : "/login";
}

export function rolePath(role: AppRole) {
  return HOME_BY_ROLE[role];
}

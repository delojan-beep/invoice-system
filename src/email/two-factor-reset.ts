import "server-only";
import { appUrl } from "@/src/jobs/data";
import { sendAndLog } from "./notify";
import { twoFactorReset } from "./templates";

/** Tells someone their authenticator was cleared, so a reset they didn't ask for gets noticed. */
export async function sendTwoFactorResetNotice(person: { name: string; email: string }, adminName: string) {
  return sendAndLog("two_factor_reset", {
    to: person.email,
    ...twoFactorReset({ name: person.name, adminName, signInLink: appUrl("/login") }),
  });
}

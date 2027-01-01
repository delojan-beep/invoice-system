"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireAccess } from "@/src/auth/dal";
import type { AppRole } from "@/src/auth/access";
import { TRANSFER_REASON } from "@/src/domain/expenses";
import { createClient } from "@/src/supabase/server";

// Every action: check the role again, validate, let the database enforce the rules,
// then refresh the page. The database functions write the audit event.

export type TransferState = { error?: string; message?: string };

const EXPENSE_ROLES: AppRole[] = ["accounts", "admin"];

const GONE = "That payment no longer exists. Refresh the page and try again.";
const CHANGED = "This payment was changed somewhere else. Refresh the page to see its current state.";

const idSchema = z.string().uuid();

function failure(error: { message?: string }): TransferState {
  return { error: error.message ?? String(error) };
}

/** Marks an incoming payment as a transfer between own accounts. It then leaves the totals. */
export async function markTransferIn(transactionId: string): Promise<TransferState> {
  await requireAccess(EXPENSE_ROLES);
  const id = idSchema.safeParse(transactionId);
  if (!id.success) return { error: GONE };

  const supabase = await createClient();
  const { data: row, error: readError } = await supabase
    .from("bank_transactions")
    .select("amount_minor, no_bill_reason")
    .eq("id", id.data)
    .maybeSingle();
  if (readError) return failure(readError);
  if (!row) return { error: GONE };
  if (row.amount_minor <= 0) return { error: "Only money in can be marked as a transfer here. Money out is marked on Reconcile." };
  if (row.no_bill_reason === TRANSFER_REASON) return { message: "Already marked as a transfer" };
  if (row.no_bill_reason !== null) return { error: CHANGED };

  const { error } = await supabase.rpc("reconcile_set_no_bill", { p_transaction: id.data, p_reason: TRANSFER_REASON });
  if (error) return failure(error);
  refresh();
  return { message: "Marked as a transfer" };
}

/** Puts an incoming payment marked as a transfer back in the totals. */
export async function undoTransferIn(transactionId: string): Promise<TransferState> {
  await requireAccess(EXPENSE_ROLES);
  const id = idSchema.safeParse(transactionId);
  if (!id.success) return { error: GONE };

  const supabase = await createClient();
  const { data: row, error: readError } = await supabase
    .from("bank_transactions")
    .select("amount_minor, no_bill_reason")
    .eq("id", id.data)
    .maybeSingle();
  if (readError) return failure(readError);
  if (!row) return { error: GONE };
  if (row.amount_minor <= 0 || row.no_bill_reason !== TRANSFER_REASON) return { error: CHANGED };

  const { error } = await supabase.rpc("reconcile_clear_no_bill", { p_transaction: id.data });
  if (error) return failure(error);
  refresh();
  return { message: "Back in the totals" };
}

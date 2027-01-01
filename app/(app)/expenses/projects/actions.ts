"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireAccess } from "@/src/auth/dal";
import type { AppRole } from "@/src/auth/access";
import { createClient } from "@/src/supabase/server";

// Every action: check the role again, validate, let the database enforce the rules,
// write the audit event, then refresh the page. Errors come back for the form to show.

/** `field` names the input the error belongs to, so it can be shown beside that input. */
export type ProjectFormState = { error?: string; message?: string; field?: string };

const EXPENSE_ROLES: AppRole[] = ["accounts", "admin"];

const DUPLICATE_NAME = "There is already a project with that name.";
const GONE = "That project no longer exists. Refresh the page and try again.";

const nameSchema = z.object({
  name: z.string().trim().min(1, "Enter the project name").max(120, "Keep the project name under 120 characters"),
});

function failure(error: { message?: string }): ProjectFormState {
  return { error: error.message ?? String(error) };
}

/** Audit trail entry for a project change. The project's id and name go in the detail. */
async function logProjectEvent(
  actorId: string,
  action: "save_project" | "archive_project",
  detail: Record<string, string | boolean>,
) {
  const supabase = await createClient();
  const { error } = await supabase.from("reconciliation_events").insert({ actor_id: actorId, action, detail });
  if (error) throw error;
}

/** Adds a project (no id) or renames one. Names are unique ignoring capitals and spaces. */
export async function saveProject(projectId: string | null, _prev: ProjectFormState, formData: FormData): Promise<ProjectFormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const rawName = formData.get("name");
  const parsed = nameSchema.safeParse({ name: typeof rawName === "string" ? rawName : "" });
  if (!parsed.success) return { field: "name", error: parsed.error.issues[0].message };
  const name = parsed.data.name;

  const supabase = await createClient();

  if (projectId) {
    const { data: before } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
    if (!before) return { error: GONE };
    if (before.name === name) return { message: "Saved" };

    const { data, error } = await supabase.from("projects").update({ name }).eq("id", projectId).select("id").maybeSingle();
    if (error) return error.code === "23505" ? { field: "name", error: DUPLICATE_NAME } : failure(error);
    if (!data) return { error: GONE };
    await logProjectEvent(viewer.id, "save_project", { project_id: projectId, name, old_name: before.name });
    refresh();
    return { message: "Saved" };
  }

  const { data, error } = await supabase.from("projects").insert({ name }).select("id").single();
  if (error) return error.code === "23505" ? { field: "name", error: DUPLICATE_NAME } : failure(error);
  await logProjectEvent(viewer.id, "save_project", { project_id: data.id, name });
  refresh();
  return { message: "Project added" };
}

/** Archives a project, or restores it. Its bills keep the project either way. */
export async function setProjectArchived(projectId: string, archived: boolean): Promise<ProjectFormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", projectId)
    .select("name")
    .maybeSingle();
  if (error) return failure(error);
  if (!data) return { error: GONE };

  await logProjectEvent(viewer.id, "archive_project", { project_id: projectId, name: data.name, archived });
  refresh();
  return { message: archived ? "Archived" : "Restored" };
}

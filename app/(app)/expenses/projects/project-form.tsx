"use client";

import { useEffect, useId, useRef } from "react";
import { CheckedForm } from "@/src/ui/checked-form";
import { Btn, Input, Label, Message } from "@/src/ui/controls";
import { useFormAction } from "@/src/ui/use-form-action";
import type { ProjectFormState } from "./actions";

/** Add or rename a project: one field, with the name error shown beside it. */
export function ProjectForm({
  action,
  name,
  submitLabel,
  clearOnSuccess = false,
}: {
  action: (prev: ProjectFormState, formData: FormData) => Promise<ProjectFormState>;
  name?: string;
  submitLabel: string;
  /** Empties the field after a successful add, so the next project can be typed. */
  clearOnSuccess?: boolean;
}) {
  const [state, onSubmit, pending] = useFormAction(action);
  const formRef = useRef<HTMLFormElement>(null);
  const errorId = useId();
  const nameError = state.field === "name" ? state.error : undefined;

  useEffect(() => {
    if (clearOnSuccess && state.message) formRef.current?.reset();
  }, [state, clearOnSuccess]);

  return (
    <CheckedForm ref={formRef} onSubmit={onSubmit} className="flex flex-col gap-4">
      <Label text="Project name" error={nameError} errorId={errorId}>
        <Input
          name="name"
          type="text"
          required
          maxLength={120}
          defaultValue={name ?? ""}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? errorId : undefined}
          className="w-full sm:max-w-md"
        />
      </Label>
      <div className="flex flex-col gap-2">
        <div>
          <Btn type="submit" disabled={pending}>
            {pending ? "Saving…" : submitLabel}
          </Btn>
        </div>
        <Message error={nameError ? undefined : state.error} message={state.message} />
      </div>
    </CheckedForm>
  );
}

"use client";

import { useActionState, useId } from "react";
import { UserPlus } from "lucide-react";
import { addStudentAction, type StudentActionState } from "@/app/actions/students";
import { CredentialsNotice } from "@/components/students/credentials-notice";
import { ErrorBanner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function AddStudentForm() {
  const [state, action, pending] = useActionState<StudentActionState, FormData>(addStudentAction, {});
  const id = useId();

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4 rounded-lg border border-border bg-elevated p-4">
      <h2 id={`${id}-title`} className="text-sm font-semibold">
        Add a student
      </h2>
      <form action={action} className="flex flex-col gap-3">
        <Field label="E-mail" htmlFor={`${id}-email`}>
          <Input id={`${id}-email`} name="email" type="email" required autoComplete="off" placeholder="student@example.com" />
        </Field>
        <Field label="Name (optional)" htmlFor={`${id}-name`}>
          <Input id={`${id}-name`} name="name" maxLength={80} autoComplete="off" />
        </Field>
        <Field label="Monthly limit, USD" htmlFor={`${id}-limit`} hint="Generation stops when the student reaches it. It starts again on the 1st of each month.">
          <Input id={`${id}-limit`} name="limit" inputMode="decimal" required defaultValue="5" />
        </Field>
        <Button type="submit" variant="primary" loading={pending}>
          <UserPlus className="size-4" aria-hidden /> Add student
        </Button>
      </form>
      {state.error ? <ErrorBanner title="Student not added" message={state.error} /> : null}
      {state.credentials ? <CredentialsNotice credentials={state.credentials} /> : null}
    </section>
  );
}

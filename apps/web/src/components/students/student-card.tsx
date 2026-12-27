"use client";

import { useActionState, useId } from "react";
import { KeyRound, Pause, Play } from "lucide-react";
import { resetStudentPasswordAction, setStudentLimitAction, setStudentStatusAction, type StudentActionState } from "@/app/actions/students";
import type { StudentView } from "@/lib/students/service";
import { formatDate, formatUsd } from "@/lib/client/format";
import { cn } from "@/lib/utils/cn";
import { CredentialsNotice } from "@/components/students/credentials-notice";
import { Badge } from "@/components/ui/badge";
import { ErrorBanner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function StudentCard({ student }: { student: StudentView }) {
  const id = useId();
  const [limitState, limitAction, savingLimit] = useActionState<StudentActionState, FormData>(setStudentLimitAction, {});
  const [statusState, statusAction, savingStatus] = useActionState<StudentActionState, FormData>(setStudentStatusAction, {});
  const [passwordState, passwordAction, savingPassword] = useActionState<StudentActionState, FormData>(resetStudentPasswordAction, {});

  const blocked = student.status === "blocked";
  const used = student.spent_usd + student.reserved_usd;
  const ratio = student.monthly_limit_usd > 0 ? Math.min(1, used / student.monthly_limit_usd) : 1;
  const error = limitState.error ?? statusState.error ?? passwordState.error;

  return (
    <article aria-label={student.name ?? student.email} className="flex flex-col gap-3 rounded-lg border border-border bg-elevated p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{student.name ?? student.email}</h2>
          {student.name ? <p className="truncate text-xs text-muted">{student.email}</p> : null}
        </div>
        <Badge tone={blocked ? "danger" : "success"}>{blocked ? "paused" : "active"}</Badge>
      </div>

      <div>
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] tabular-nums">
          <span>
            {formatUsd(used, 2)} <span className="text-muted">of {formatUsd(student.monthly_limit_usd, 2)} this month</span>
          </span>
          <span className="text-xs text-muted">
            {student.generations} {student.generations === 1 ? "generation" : "generations"}
            {student.last_generation_at ? `, last ${formatDate(student.last_generation_at)}` : ""}
          </span>
        </p>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-hover" role="meter" aria-label="Limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}>
          <div className={cn("h-full rounded-full", ratio >= 1 ? "bg-danger" : ratio >= 0.8 ? "bg-warning" : "bg-accent")} style={{ width: `${ratio * 100}%` }} />
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action={limitAction} className="flex items-end gap-2">
          <input type="hidden" name="id" value={student.id} />
          <Field label="Monthly limit, USD" htmlFor={`${id}-limit`}>
            {/* Keyed by the saved value, so the field shows what the server stored. */}
            <Input key={student.monthly_limit_usd} id={`${id}-limit`} name="limit" inputMode="decimal" required defaultValue={String(student.monthly_limit_usd)} className="w-28" />
          </Field>
          <Button type="submit" variant="outline" loading={savingLimit}>
            Save
          </Button>
        </form>
        <div className="flex flex-wrap gap-2">
          <form action={passwordAction}>
            <input type="hidden" name="id" value={student.id} />
            <Button type="submit" size="sm" variant="ghost" loading={savingPassword}>
              <KeyRound className="size-3.5" aria-hidden /> New password
            </Button>
          </form>
          <form action={statusAction}>
            <input type="hidden" name="id" value={student.id} />
            <input type="hidden" name="status" value={blocked ? "active" : "blocked"} />
            <Button type="submit" size="sm" variant={blocked ? "outline" : "danger"} loading={savingStatus}>
              {blocked ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
              {blocked ? "Restore access" : "Pause access"}
            </Button>
          </form>
        </div>
      </div>

      {error ? <ErrorBanner title="Not saved" message={error} /> : null}
      {passwordState.credentials ? <CredentialsNotice credentials={passwordState.credentials} /> : null}
    </article>
  );
}

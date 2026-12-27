"use client";

import { TriangleAlert } from "lucide-react";
import type { StudentCredentials } from "@/lib/students/service";
import { CopyButton } from "@/components/ui/copy-button";

/** Sign-in details for the owner to pass on. Rendered from the action result, so a reload removes them. */
export function CredentialsNotice({ credentials }: { credentials: StudentCredentials }) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return (
    <section aria-live="polite" aria-label="Sign-in details" className="flex flex-col gap-3 rounded-md border border-success/40 bg-success/5 p-3">
      <p className="flex items-start gap-2 text-xs text-fg-2">
        <TriangleAlert className="mt-px size-4 shrink-0 text-warning" aria-hidden />
        Copy these details now and send them to the student. The password is shown only once.
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
        <dt className="text-muted">E-mail</dt>
        <dd className="break-all">{credentials.email}</dd>
        <dt className="text-muted">Password</dt>
        <dd className="font-mono break-all">{credentials.password}</dd>
      </dl>
      <CopyButton value={`${origin}/login\n${credentials.email}\n${credentials.password}`} label="Copy sign-in details" variant="primary" className="self-start" />
    </section>
  );
}

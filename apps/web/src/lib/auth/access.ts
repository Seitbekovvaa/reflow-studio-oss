import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkOwner } from "@/lib/auth/owner";
import type { Database } from "@/lib/db/types";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * Who may use the studio, and as what.
 *
 * - `owner`: an address in OWNER_EMAILS. Manages provider keys, API keys, students.
 * - `student`: invited by an owner (table `students`). Creates and sees only their
 *   own work, within a monthly limit.
 *
 * The student row is looked up by user id and wins over the e-mail check: a
 * student can change the address of their own Supabase account, and must not
 * become an owner by picking an unused OWNER_EMAILS address.
 */
export type StudioRole = "owner" | "student";

export type AccessDenial = "not_allowed" | "owner_list_missing" | "student_blocked";

export type AccessResult = { allowed: true; role: StudioRole } | { allowed: false; reason: AccessDenial };

/** "Relation does not exist" from Postgres or PostgREST: migration 0009 has not run, so there are no students. */
function isMissingTable(error: { code?: string }): boolean {
  return error.code === "42P01" || error.code === "PGRST205";
}

export async function resolveAccess(
  user: { id: string; email?: string | null },
  options: {
    admin?: SupabaseClient<Database>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<AccessResult> {
  const admin = options.admin ?? supabaseAdmin();
  const { data: student, error } = await admin.from("students").select("status").eq("user_id", user.id).maybeSingle();
  // Fail closed: without this answer a student could pass as an owner.
  if (error && !isMissingTable(error)) throw new Error(`could not check access: ${error.message}`);
  if (student) return student.status === "active" ? { allowed: true, role: "student" } : { allowed: false, reason: "student_blocked" };
  const owner = checkOwner(user.email, options.env ?? process.env);
  return owner.allowed ? { allowed: true, role: "owner" } : owner;
}

export function accessDeniedMessage(reason: AccessDenial): string {
  switch (reason) {
    case "owner_list_missing":
      return "This deployment has no OWNER_EMAILS configured. Set it in the environment to sign in.";
    case "student_blocked":
      return "Your access is paused. Ask the studio owner to turn it back on.";
    default:
      return "This account is not allowed to use this studio.";
  }
}

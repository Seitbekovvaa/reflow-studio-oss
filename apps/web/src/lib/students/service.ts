import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ownerEmails } from "@/lib/auth/owner";
import type { Database, StudentRow, StudentStatus } from "@/lib/db/types";
import { STUDENT_CLAIM } from "@/lib/auth/student-claim";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * Students of a studio. Every function takes the owner's workspace id and only
 * touches students of that studio; callers check the owner role first.
 * Accounts are created with a generated password through the Auth admin API, so
 * no e-mail has to be sent (Supabase's built-in mailer reaches only the project's team).
 */

export interface StudentView {
  id: string;
  email: string;
  name: string | null;
  status: StudentStatus;
  monthly_limit_usd: number;
  /** Settled this month (UTC). */
  spent_usd: number;
  /** Held for running jobs. */
  reserved_usd: number;
  /** Generations started this month, failed ones not counted. */
  generations: number;
  last_generation_at: string | null;
}

/** Shown to the owner once; the password is not stored anywhere else in readable form. */
export interface StudentCredentials {
  email: string;
  password: string;
}

/** An error whose message is meant for the owner. */
export class StudentError extends Error {}

export const MAX_STUDENT_LIMIT_USD = 10_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** No look-alikes (0/o, 1/l/i): people type these from a chat message. */
const PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Four groups of four, about 79 bits. */
export function generatePassword(): string {
  // Bytes past the last full multiple of the alphabet are redrawn, so every symbol is equally likely.
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  let chars = "";
  while (chars.length < 16) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && chars.length < 16) chars += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
    }
  }
  return chars.replace(/(.{4})(?=.)/g, "$1-");
}

/** Parse a limit typed by the owner. Accepts a decimal comma; rounds down to cents. */
export function parseLimit(value: string): number {
  const text = value.trim().replace(",", ".");
  const amount = Number(text);
  if (text === "" || !Number.isFinite(amount) || amount < 0) throw new StudentError("Enter the monthly limit in US dollars, for example 5.");
  if (amount > MAX_STUDENT_LIMIT_USD) throw new StudentError(`The limit can be at most $${MAX_STUDENT_LIMIT_USD}.`);
  return Math.floor(amount * 100 + 1e-6) / 100;
}

function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export async function listStudents(studioId: string, options: { admin?: SupabaseClient<Database>; now?: Date } = {}): Promise<StudentView[]> {
  const admin = options.admin ?? supabaseAdmin();
  const [students, usage] = await Promise.all([
    admin.from("students").select("*").eq("studio_workspace_id", studioId).order("created_at", { ascending: false }),
    admin.rpc("studio_student_usage", {
      p_studio_workspace_id: studioId,
      p_month_start: monthStart(options.now ?? new Date()),
    }),
  ]);
  if (students.error) throw new Error(`could not load students: ${students.error.message}`);
  if (usage.error) throw new Error(`could not load student usage: ${usage.error.message}`);
  const byId = new Map((usage.data ?? []).map((u) => [u.student_id, u]));
  return (students.data ?? []).map((s) => {
    const u = byId.get(s.id);
    return {
      id: s.id,
      email: s.email,
      name: s.display_name,
      status: s.status,
      monthly_limit_usd: Number(s.monthly_limit_usd),
      spent_usd: Number(u?.settled_usd ?? 0),
      reserved_usd: Number(u?.reserved_usd ?? 0),
      generations: Number(u?.generations ?? 0),
      last_generation_at: u?.last_generation_at ?? null,
    };
  });
}

export async function addStudent(
  input: {
    studioId: string;
    actorId: string;
    email: string;
    name?: string;
    limitUsd: number;
  },
  options: {
    admin?: SupabaseClient<Database>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<StudentCredentials> {
  const admin = options.admin ?? supabaseAdmin();
  const email = input.email.trim().toLowerCase();
  const name = input.name?.trim() || null;
  if (!EMAIL.test(email)) throw new StudentError("Enter a valid e-mail address.");
  if (name && name.length > 80) throw new StudentError("The name can be at most 80 characters.");
  if (ownerEmails(options.env ?? process.env).includes(email)) throw new StudentError("This address belongs to a studio owner.");

  // The invitation comes first: the sign-up trigger only accepts invited addresses.
  const { data: row, error } = await admin
    .from("students")
    .insert({
      studio_workspace_id: input.studioId,
      email,
      display_name: name,
      monthly_limit_usd: input.limitUsd,
      created_by: input.actorId,
    })
    .select("id")
    .single();
  if (error?.code === "23505") throw new StudentError("This student is already on the list.");
  if (error || !row) throw new Error(`could not save the student: ${error?.message ?? "no data"}`);

  const password = generatePassword();
  const { data, error: authError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { ...STUDENT_CLAIM },
    user_metadata: name ? { name } : undefined,
  });
  if (authError || !data.user) {
    // Withdraw the invitation, so the address cannot be claimed by someone else.
    await admin.from("students").delete().eq("id", row.id).is("user_id", null);
    const code = (authError as { code?: string } | null)?.code;
    if (code === "email_exists" || code === "user_already_exists") throw new StudentError("An account with this e-mail already exists in Supabase. Use another address, or delete that account first.");
    throw new Error(`could not create the account: ${authError?.message ?? "no user"}`);
  }
  return { email, password };
}

async function requireStudent(admin: SupabaseClient<Database>, studioId: string, id: string): Promise<StudentRow> {
  if (!UUID.test(id)) throw new StudentError("Unknown student.");
  const { data, error } = await admin.from("students").select("*").eq("id", id).eq("studio_workspace_id", studioId).maybeSingle();
  if (error) throw new Error(`could not load the student: ${error.message}`);
  if (!data) throw new StudentError("Unknown student.");
  return data;
}

export async function updateStudent(studioId: string, id: string, patch: { monthly_limit_usd?: number; status?: StudentStatus }, options: { admin?: SupabaseClient<Database> } = {}): Promise<void> {
  const admin = options.admin ?? supabaseAdmin();
  await requireStudent(admin, studioId, id);
  const { error } = await admin.from("students").update(patch).eq("id", id).eq("studio_workspace_id", studioId);
  if (error) throw new Error(`could not update the student: ${error.message}`);
}

/** Set a new generated password. */
export async function resetStudentPassword(studioId: string, id: string, options: { admin?: SupabaseClient<Database> } = {}): Promise<StudentCredentials> {
  const admin = options.admin ?? supabaseAdmin();
  const student = await requireStudent(admin, studioId, id);
  if (!student.user_id) throw new StudentError("This student has no account yet.");
  const password = generatePassword();
  const { data, error } = await admin.auth.admin.updateUserById(student.user_id, { password });
  if (error) throw new Error(`could not set the password: ${error.message}`);
  return { email: data.user?.email ?? student.email, password };
}

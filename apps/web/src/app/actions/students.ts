"use server";

import { revalidatePath } from "next/cache";
import { workspaceForUser } from "@/lib/auth/principal";
import { addStudent, parseLimit, resetStudentPassword, StudentError, updateStudent, type StudentCredentials } from "@/lib/students/service";
import { currentOwner } from "@/lib/supabase/server";

export interface StudentActionState {
  error?: string;
  message?: string;
  /** Sign-in details to pass on; returned once and never stored. */
  credentials?: StudentCredentials;
}

/** Run `fn` as the studio owner; everyone else is refused before anything is read or written. */
async function asOwner(fallback: string, fn: (ctx: { userId: string; studioId: string }) => Promise<StudentActionState>): Promise<StudentActionState> {
  try {
    const user = await currentOwner();
    if (!user) return { error: "Only the studio owner can manage students." };
    const workspace = await workspaceForUser(user.id);
    if (!workspace) return { error: "No workspace is attached to your account yet." };
    const state = await fn({ userId: user.id, studioId: workspace.id });
    revalidatePath("/students");
    return state;
  } catch (err) {
    if (err instanceof StudentError) return { error: err.message };
    console.error("[students]", err);
    return { error: fallback };
  }
}

export async function addStudentAction(_prev: StudentActionState, formData: FormData): Promise<StudentActionState> {
  return asOwner("Could not add the student. Check on /setup that the database is up to date, then try again.", async ({ userId, studioId }) => {
    const credentials = await addStudent({
      studioId,
      actorId: userId,
      email: String(formData.get("email") ?? ""),
      name: String(formData.get("name") ?? ""),
      limitUsd: parseLimit(String(formData.get("limit") ?? "")),
    });
    return { message: "Student added.", credentials };
  });
}

export async function setStudentLimitAction(_prev: StudentActionState, formData: FormData): Promise<StudentActionState> {
  return asOwner("Could not save the limit.", async ({ studioId }) => {
    await updateStudent(studioId, String(formData.get("id") ?? ""), {
      monthly_limit_usd: parseLimit(String(formData.get("limit") ?? "")),
    });
    return { message: "Limit saved." };
  });
}

export async function setStudentStatusAction(_prev: StudentActionState, formData: FormData): Promise<StudentActionState> {
  return asOwner("Could not change the access.", async ({ studioId }) => {
    const status = formData.get("status") === "blocked" ? "blocked" : "active";
    await updateStudent(studioId, String(formData.get("id") ?? ""), { status });
    return {
      message: status === "blocked" ? "Access paused." : "Access restored.",
    };
  });
}

export async function resetStudentPasswordAction(_prev: StudentActionState, formData: FormData): Promise<StudentActionState> {
  return asOwner("Could not set a new password.", async ({ studioId }) => {
    const credentials = await resetStudentPassword(studioId, String(formData.get("id") ?? ""));
    return {
      message: "New password set. The old one no longer works.",
      credentials,
    };
  });
}

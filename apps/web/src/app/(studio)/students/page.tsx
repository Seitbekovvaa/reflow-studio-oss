import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GraduationCap } from "lucide-react";
import { workspaceForUser } from "@/lib/auth/principal";
import { listStudents, type StudentView } from "@/lib/students/service";
import { currentMember } from "@/lib/supabase/server";
import { formatUsd } from "@/lib/client/format";
import { PageHeader } from "@/components/shell/page-header";
import { EmptyState, ErrorBanner } from "@/components/ui/banner";
import { AddStudentForm } from "@/components/students/add-student-form";
import { StudentCard } from "@/components/students/student-card";

export const metadata: Metadata = { title: "Students" };
export const dynamic = "force-dynamic";

async function load(workspaceId: string): Promise<StudentView[] | null> {
  try {
    return await listStudents(workspaceId);
  } catch (err) {
    console.error("[students]", err);
    return null;
  }
}

export default async function StudentsPage() {
  const member = await currentMember();
  if (!member) redirect("/login?next=/students");
  if (member.role !== "owner") redirect("/create/image");
  const workspace = await workspaceForUser(member.user.id);
  const students = workspace ? await load(workspace.id) : null;
  const spent = (students ?? []).reduce((sum, s) => sum + s.spent_usd + s.reserved_usd, 0);

  return (
    <div className="flex flex-col">
      <PageHeader title="Students" description="Give each student their own account and a monthly spending limit. Students use your provider keys but never see them, and each one sees only their own work." />
      <div className="grid gap-6 p-4 sm:p-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-label="Student list" className="flex min-w-0 flex-col gap-3 max-xl:order-2">
          {students === null ? (
            <ErrorBanner title="Could not load students" message="Open /setup and check that the database is up to date, then reload this page." />
          ) : students.length === 0 ? (
            <EmptyState icon={<GraduationCap className="size-5" aria-hidden />} title="No students yet" description="Add the first one with the form. You get a password to pass on; no e-mail is sent." />
          ) : (
            <>
              <p className="text-xs text-muted tabular-nums">
                {students.length} {students.length === 1 ? "student" : "students"}, {formatUsd(spent, 2)} this month
              </p>
              <ul className="flex flex-col gap-3">
                {students.map((student) => (
                  <li key={student.id}>
                    <StudentCard student={student} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <aside className="max-xl:order-1">
          <AddStudentForm />
        </aside>
      </div>
    </div>
  );
}

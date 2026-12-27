/**
 * Marker in the student's Supabase `app_metadata`, which only the service role
 * can write. It travels in the JWT, so proxy.ts can tell students from strangers
 * without a database call. It is a coarse first gate: pages, server actions and
 * the API ask the database (lib/auth/access.ts), which also knows about blocked
 * students. Pure, so the proxy and tests can import it.
 */
export const STUDENT_CLAIM = { studio_role: "student" } as const;

export function hasStudentClaim(claims: { app_metadata?: unknown } | null | undefined): boolean {
  const meta = claims?.app_metadata;
  return typeof meta === "object" && meta !== null && (meta as Record<string, unknown>).studio_role === STUDENT_CLAIM.studio_role;
}

/** Pages only an owner may open. The pages check the role themselves; the proxy redirects early. */
const OWNER_PREFIXES = ["/settings", "/students"] as const;

export function isOwnerPath(pathname: string): boolean {
  return OWNER_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

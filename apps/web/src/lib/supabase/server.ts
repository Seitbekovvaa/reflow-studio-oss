import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";
import { resolveAccess } from "@/lib/auth/access";
import type { Database } from "@/lib/db/types";
import { supabasePublicConfig } from "@/lib/supabase/keys";

/** Cookie-backed client for Server Components, Server Actions and Route Handlers (honours RLS). */
export async function supabaseServer() {
  // cookies() first: it marks the route dynamic, so prerendering at build time bails out before the config check.
  const cookieStore = await cookies();
  const config = supabasePublicConfig();
  if (!config) throw new Error("Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see /setup).");
  return createServerClient<Database>(config.url, config.key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component: cookies are refreshed by proxy.ts instead.
        }
      },
    },
  });
}

/**
 * Signed-in user whether or not they may use the studio (login page only).
 * Memoized per request with React `cache()`, so a layout and its page share
 * one Supabase Auth round trip.
 */
export const currentSessionUser = cache(async () => {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
});

/** Signed-in user with their studio role, or null when they may not use the studio. Memoized per request. */
export const currentMember = cache(async () => {
  const user = await currentSessionUser();
  if (!user) return null;
  const access = await resolveAccess(user);
  return access.allowed ? { user, role: access.role } : null;
});

/** Current user when they may use the studio (owner or active student), otherwise null (treated as signed out). */
export async function currentUser() {
  return (await currentMember())?.user ?? null;
}

/** Current user when they own the studio, otherwise null. For provider keys, API keys, storage and students. */
export async function currentOwner() {
  const member = await currentMember();
  return member?.role === "owner" ? member.user : null;
}

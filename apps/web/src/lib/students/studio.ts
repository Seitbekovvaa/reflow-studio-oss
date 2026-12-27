import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";

/** Links never change once a workspace exists, so they can be kept for the life of the process. */
const parents = new Map<string, string>();

/** The studio a workspace belongs to: itself, or the parent of a student workspace. */
export async function studioWorkspaceId(workspaceId: string): Promise<string> {
  const known = parents.get(workspaceId);
  if (known) return known;
  const { data, error } = await supabaseAdmin().from("workspaces").select("parent_workspace_id").eq("id", workspaceId).maybeSingle();
  // 42703: the column arrives with migration 0009; before it there are no students.
  if (error && error.code !== "42703") throw new Error(`could not read the workspace: ${error.message}`);
  if (!data) return workspaceId;
  const studioId = data.parent_workspace_id ?? workspaceId;
  if (parents.size > 5_000) parents.clear();
  parents.set(workspaceId, studioId);
  return studioId;
}

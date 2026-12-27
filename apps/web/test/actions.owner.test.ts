import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Server actions are public endpoints: anyone signed in can replay one by its id,
 * whatever the menu shows. Each owner action must refuse a caller who is not the
 * owner before it touches the database.
 */
const { currentOwner, admin } = vi.hoisted(() => ({
  currentOwner: vi.fn(async () => null),
  admin: vi.fn(() => {
    throw new Error("the database was touched");
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  currentOwner,
  currentUser: async () => ({ id: "student" }),
  currentMember: async () => ({ user: { id: "student" }, role: "student" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: admin }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const providers = await import("@/app/actions/providers");
const apiKeys = await import("@/app/actions/api-keys");
const students = await import("@/app/actions/students");

const form = new FormData();
for (const [name, value] of Object.entries({
  provider: "fal",
  secret: "a-forged-provider-key",
  preference: "fal",
  name: "key",
  scopes: "read",
  id: "00000000-0000-4000-8000-000000000000",
  email: "friend@school.dev",
  limit: "999",
  status: "active",
}))
  form.set(name, value);

const actions = Object.entries({
  ...providers,
  ...apiKeys,
  ...students,
}).filter(([, value]) => typeof value === "function") as Array<[string, (prev: object, form: FormData) => Promise<{ error?: string }>]>;

describe("owner actions", () => {
  beforeEach(() => {
    currentOwner.mockClear();
    admin.mockClear();
  });

  it("covers every exported action", () => {
    expect(actions.map(([name]) => name).sort()).toEqual([
      "addStudentAction",
      "applyStorageCorsAction",
      "createApiKeyAction",
      "removeProviderKeyAction",
      "resetStudentPasswordAction",
      "revokeApiKeyAction",
      "saveProviderKeyAction",
      "setProviderPreferenceAction",
      "setStudentLimitAction",
      "setStudentStatusAction",
      "testProviderKeyAction",
      "testStorageAction",
    ]);
  });

  it.each(actions)("%s refuses a student", async (_name, action) => {
    const state = await action({}, form);
    expect(state.error).toMatch(/^Only the studio owner/);
    expect(currentOwner).toHaveBeenCalledOnce();
    expect(admin).not.toHaveBeenCalled();
  });
});

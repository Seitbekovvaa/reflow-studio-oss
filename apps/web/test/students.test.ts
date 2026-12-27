import { sha256Hex } from "@reflow/core";
import { beforeEach, describe, expect, it } from "vitest";
import { resolveAccess } from "@/lib/auth/access";
import { clearApiKeyCaches, verifyApiKey } from "@/lib/auth/api-keys";
import { requireOwner } from "@/lib/auth/principal";
import { hasStudentClaim, isOwnerPath, STUDENT_CLAIM } from "@/lib/auth/student-claim";
import { addStudent, generatePassword, listStudents, parseLimit, resetStudentPassword, updateStudent } from "@/lib/students/service";
import { createFakeSupabase, type FakeSupabase } from "./_fake-supabase";
import { createHarness, falBinding, makeModel, mockBinding, rejection, StubProvider, type Harness } from "./_harness";

const ENV = { OWNER_EMAILS: "owner@studio.dev", NODE_ENV: "production" };

let supa: FakeSupabase;
let ownerId: string;
let studioId: string;

beforeEach(() => {
  supa = createFakeSupabase();
  supa.db.allowedEmails.add("owner@studio.dev");
  ownerId = supa.db.createAuthUser({
    email: "owner@studio.dev",
    emailConfirmed: true,
  }).user!.id;
  studioId = supa.db.rows("workspaces")[0]!.id;
});

const add = (email = "aya@school.dev", extra: { name?: string; limitUsd?: number } = {}) => addStudent({ studioId, actorId: ownerId, email, limitUsd: 5, ...extra }, { admin: supa.client, env: ENV });

describe("resolveAccess", () => {
  const access = (user: { id: string; email?: string }) => resolveAccess(user, { admin: supa.client, env: ENV });

  it("tells owners, students and strangers apart", async () => {
    await add();
    const student = supa.db.rows("students")[0]!;
    expect(await access({ id: ownerId, email: "owner@studio.dev" })).toEqual({
      allowed: true,
      role: "owner",
    });
    expect(await access({ id: student.user_id!, email: "aya@school.dev" })).toEqual({ allowed: true, role: "student" });
    expect(await access({ id: "nobody", email: "stranger@else.dev" })).toEqual({
      allowed: false,
      reason: "not_allowed",
    });
  });

  it("keeps a student a student after they change their e-mail to an owner address", async () => {
    await add();
    const student = supa.db.rows("students")[0]!;
    expect(await access({ id: student.user_id!, email: "owner@studio.dev" })).toEqual({ allowed: true, role: "student" });
  });

  it("keeps a student a student in development without OWNER_EMAILS", async () => {
    await add();
    const student = supa.db.rows("students")[0]!;
    expect(await resolveAccess({ id: student.user_id! }, { admin: supa.client, env: { NODE_ENV: "development" } })).toEqual({ allowed: true, role: "student" });
  });

  it("refuses a blocked student", async () => {
    await add();
    const student = supa.db.rows("students")[0]!;
    await updateStudent(studioId, student.id, { status: "blocked" }, { admin: supa.client });
    expect(await access({ id: student.user_id!, email: "aya@school.dev" })).toEqual({ allowed: false, reason: "student_blocked" });
  });

  it("fails closed when the lookup fails, but treats a missing table as no students", async () => {
    const failing = (code: string) =>
      ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: { code, message: "boom" },
              }),
            }),
          }),
        }),
      }) as never;
    await expect(resolveAccess({ id: ownerId, email: "owner@studio.dev" }, { admin: failing("57014"), env: ENV })).rejects.toThrow(/could not check access/);
    expect(await resolveAccess({ id: ownerId, email: "owner@studio.dev" }, { admin: failing("PGRST205"), env: ENV })).toEqual({ allowed: true, role: "owner" });
  });

  it("requireOwner refuses students", () => {
    expect(() => requireOwner({ role: "owner" })).not.toThrow();
    expect(() => requireOwner({ role: "student" })).toThrow(/only the studio owner/);
  });
});

describe("API keys", () => {
  it("never work for a student, even when a row exists", async () => {
    clearApiKeyCaches();
    await add();
    const student = supa.db.rows("students")[0]!;
    const secret = "rfl_student.secret.value.0123456789";
    supa.db.seed("api_keys", {
      workspace_id: student.workspace_id!,
      user_id: student.user_id!,
      name: "x",
      prefix: secret.slice(0, 12),
      key_hash: await sha256Hex(secret),
      scopes: ["generate", "read"],
    });
    expect(await verifyApiKey(secret, { admin: supa.client })).toBeNull();
  });
});

describe("proxy rules", () => {
  it("recognises the marker only in app_metadata", () => {
    expect(hasStudentClaim({ app_metadata: { ...STUDENT_CLAIM } })).toBe(true);
    for (const claims of [null, {}, { app_metadata: null }, { app_metadata: { studio_role: "owner" } }, { user_metadata: { ...STUDENT_CLAIM } }]) expect(hasStudentClaim(claims)).toBe(false);
  });

  it("lists the owner pages on segment boundaries", () => {
    for (const path of ["/settings", "/settings/providers", "/settings/api-keys", "/students"]) expect(isOwnerPath(path), path).toBe(true);
    for (const path of ["/", "/library", "/usage", "/settingsx", "/create/image"]) expect(isOwnerPath(path), path).toBe(false);
  });
});

describe("managing students", () => {
  it("creates a confirmed account with its own workspace under the studio", async () => {
    const credentials = await add(" Aya@School.dev ", {
      name: "Aya",
      limitUsd: 7.5,
    });
    expect(credentials.email).toBe("aya@school.dev");
    const student = supa.db.rows("students")[0]!;
    expect(student).toMatchObject({
      email: "aya@school.dev",
      display_name: "Aya",
      monthly_limit_usd: 7.5,
      status: "active",
      studio_workspace_id: studioId,
      created_by: ownerId,
    });
    expect(supa.db.find("workspaces", student.workspace_id!)).toMatchObject({
      name: "Aya",
      parent_workspace_id: studioId,
    });
    const user = supa.db.users.find((u) => u.id === student.user_id)!;
    expect(user).toMatchObject({
      app_metadata: { studio_role: "student" },
      password: credentials.password,
    });
    expect(user.email_confirmed_at).not.toBeNull();
    const memberships = supa.db.rows("workspace_members").filter((m) => m.user_id === student.user_id);
    expect(memberships.map((m) => m.workspace_id)).toEqual([student.workspace_id]);
  });

  it("refuses duplicates, owners and invalid addresses", async () => {
    await add();
    await expect(add("AYA@school.dev")).rejects.toThrow(/already on the list/);
    await expect(add("owner@studio.dev")).rejects.toThrow(/belongs to a studio owner/);
    await expect(add("not-an-address")).rejects.toThrow(/valid e-mail/);
    expect(supa.db.rows("students")).toHaveLength(1);
  });

  it("withdraws the invitation when the account cannot be created", async () => {
    supa.db.allowedEmails.add("old@school.dev");
    supa.db.createAuthUser({ email: "old@school.dev" });
    await expect(add("old@school.dev")).rejects.toThrow(/already exists in Supabase/);
    expect(supa.db.rows("students")).toHaveLength(0);
  });

  it("does not touch students of another studio", async () => {
    await add();
    const { id } = supa.db.rows("students")[0]!;
    await expect(updateStudent("another-studio", id, { monthly_limit_usd: 100 }, { admin: supa.client })).rejects.toThrow(/Unknown student/);
    await expect(resetStudentPassword("another-studio", id, { admin: supa.client })).rejects.toThrow(/Unknown student/);
    expect(supa.db.rows("students")[0]!.monthly_limit_usd).toBe(5);
  });

  it("sets a new password", async () => {
    const first = await add();
    const student = supa.db.rows("students")[0]!;
    const next = await resetStudentPassword(studioId, student.id, {
      admin: supa.client,
    });
    expect(next.password).not.toBe(first.password);
    expect(supa.db.users.find((u) => u.id === student.user_id)?.password).toBe(next.password);
  });

  it("lists students with this month's figures", async () => {
    await add();
    const student = supa.db.rows("students")[0]!;
    supa.db.seed("ledger_entries", {
      workspace_id: student.workspace_id!,
      entry_type: "settlement",
      amount_usd: 1.25,
    });
    supa.db.seed("ledger_entries", {
      workspace_id: student.workspace_id!,
      entry_type: "reservation",
      amount_usd: 0.5,
    });
    supa.db.seed("generations", {
      workspace_id: student.workspace_id!,
      model_id: "m",
      output_type: "image",
      request: {},
    });
    const [view] = await listStudents(studioId, { admin: supa.client });
    expect(view).toMatchObject({
      email: "aya@school.dev",
      monthly_limit_usd: 5,
      spent_usd: 1.25,
      reserved_usd: 0.5,
      generations: 1,
    });
    expect(JSON.stringify(view)).not.toMatch(/user_id|workspace/);
  });

  it("generates passwords people can type", () => {
    const seen = new Set(Array.from({ length: 50 }, generatePassword));
    expect(seen.size).toBe(50);
    for (const password of seen) expect(password).toMatch(/^([a-hjkmnp-z2-9]{4}-){3}[a-hjkmnp-z2-9]{4}$/);
  });

  it("parses limits, with a decimal comma and never above the ceiling", () => {
    expect(parseLimit(" 5 ")).toBe(5);
    expect(parseLimit("2,50")).toBe(2.5);
    expect(parseLimit("0.29")).toBe(0.29);
    expect(parseLimit("0")).toBe(0);
    for (const bad of ["", "abc", "-1", "NaN", "Infinity", "1000000"]) expect(() => parseLimit(bad), bad).toThrow();
  });
});

describe("spending limits", () => {
  /** Two students of the harness studio, each limited to $0.25 (the fixture image costs $0.10). */
  function withStudents(options: Parameters<typeof createHarness>[0] = {}) {
    const h = createHarness(options);
    const student = (name: string) => {
      const ws = h.db.seed("workspaces", {
        id: `ws-${name}`,
        slug: name,
        name,
        parent_workspace_id: h.workspace.id,
      });
      h.db.seed("students", {
        id: `st-${name}`,
        studio_workspace_id: h.workspace.id,
        email: `${name}@school.dev`,
        monthly_limit_usd: 0.25,
        user_id: `user-${name}`,
        workspace_id: ws.id,
      });
      return { workspaceId: ws.id, userId: `user-${name}` };
    };
    return { h, aya: student("aya"), dan: student("dan") };
  }
  const create = (h: Harness, principal: { workspaceId: string; userId: string }) => h.create({}, { principal });

  it("stops a student at their own limit and leaves the others alone", async () => {
    const { h, aya, dan } = withStudents();
    await create(h, aya);
    await create(h, aya);
    const error = await rejection(create(h, aya));
    expect(error.code).toBe("insufficient_credits");
    expect(error.message).toMatch(/your monthly limit of \$0\.25/);
    await create(h, dan);
    await h.create();
    // The refused job never reached the provider.
    expect(h.mock.jobs.size).toBe(4);
  });

  it("does not overshoot with parallel submissions", async () => {
    const { h, aya } = withStudents();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => create(h, aya)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  });

  it("counts students towards the studio budget without showing them its totals", async () => {
    const { h, aya, dan } = withStudents({ monthlyBudgetUsd: 0.3 });
    await create(h, aya);
    await create(h, dan);
    await h.create();
    const student = await rejection(create(h, dan));
    expect(student.message).toBe("the studio's monthly budget is used up; ask the studio owner");
    expect(JSON.stringify(student.toJSON())).not.toMatch(/budget_usd|settled/);
    expect((await rejection(h.create())).message).toMatch(/monthly budget of \$0\.30/);
    expect(await h.service.monthToDateSpend(h.workspace.id)).toEqual({
      settled_usd: 0,
      reserved_usd: 0.3,
    });
  });

  it("refuses blocked students and a zero limit", async () => {
    const { h, aya, dan } = withStudents();
    h.db.patch("students", "st-aya", { status: "blocked" });
    h.db.patch("students", "st-dan", { monthly_limit_usd: 0 });
    expect((await rejection(create(h, aya))).status).toBe(403);
    expect((await rejection(create(h, dan))).code).toBe("insufficient_credits");
    expect(h.mock.jobs.size).toBe(0);
  });

  it("keeps students away from models and providers without a known price", async () => {
    const unpriced = makeModel({
      id: "unpriced",
      bindings: [mockBinding({ pricing: undefined })],
    });
    const mixed = makeModel({
      id: "mixed",
      bindings: [falBinding({ pricing: undefined }), mockBinding()],
    });
    const fal = new StubProvider("fal");
    const { h, aya } = withStudents({
      models: [unpriced, mixed],
      providers: [fal],
    });
    expect((await rejection(h.create({ model: "unpriced" }, { principal: aya }))).message).toMatch(/no known price/);
    expect((await h.create({ model: "mixed" }, { principal: aya })).provider).toBe("mock");
    expect(fal.submitCalls).toHaveLength(0);
    // The owner may still use it.
    expect((await h.create({ model: "unpriced" })).state).toBe("queued");
  });

  it("separates libraries: a student cannot open, use, cancel or delete other work", async () => {
    const { h, aya, dan } = withStudents();
    const own = await h.create();
    const hers = await create(h, aya);
    for (const id of [own.id, hers.id]) {
      expect((await rejection(h.service.getGeneration(id, { workspaceId: dan.workspaceId }))).code).toBe("not_found");
      expect((await rejection(h.service.cancelGeneration(id, dan.workspaceId))).code).toBe("not_found");
      expect((await rejection(h.create({ medias: [{ role: "image_references", value: id }] }, { principal: dan }))).code).toBe("media_unresolved");
    }
    expect((await h.service.listGenerations(dan.workspaceId)).items).toEqual([]);
    expect((await h.service.listGenerations(aya.workspaceId)).items.map((g) => g.id)).toEqual([hers.id]);
  });

  it("shows a student their limit but not the provider accounts", async () => {
    const { h, aya } = withStudents({
      monthlyBudgetUsd: 50,
      providers: [new StubProvider("kie", { balance: { native: 900, unit: "credits" } })],
    });
    expect(await h.service.balance(aya.workspaceId, { includeProviders: false })).toMatchObject({ monthly_budget_usd: 0.25, providers: [] });
    expect(await h.service.balance(h.workspace.id)).toMatchObject({
      monthly_budget_usd: 50,
      providers: [{ provider: "kie", native: 900 }],
    });
  });
});

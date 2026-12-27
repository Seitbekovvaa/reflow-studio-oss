-- Reflow Studio 0009: students.
--
-- An owner can invite students. A student signs in with their own account, gets a
-- separate workspace (own library, own ledger) and a monthly spending limit. The
-- studio's provider keys pay for the jobs, but only the server ever reads them.
--
-- 1. workspaces.parent_workspace_id links a student workspace to the studio whose
--    provider keys and total budget it uses (null = a studio).
-- 2. public.students is the invitation list: limit, status, account, workspace.
--    Service role only.
-- 3. The sign-up trigger also accepts invited students, and handle_new_user() gives
--    them their own workspace instead of a membership in the studio.
-- 4. is_workspace_member() is false for student workspaces, so a student who calls
--    PostgREST, Realtime or Storage directly with the public key reads nothing.
--    (generations.provider_input holds the callback token of a job; with it a
--    student could forge a "failed" callback and get the reservation back.)
-- 5. month_to_date_spend() of a studio includes its students, and
--    reserve_studio_budget() checks the student's limit and the studio cap in one
--    transaction. reserve_budget() stays for deployments that are still rolling out.

-- ---------------------------------------------------------------------------
-- 1. Student workspaces
-- ---------------------------------------------------------------------------
alter table public.workspaces
  add column if not exists parent_workspace_id uuid references public.workspaces(id) on delete cascade;
create index if not exists workspaces_parent_idx on public.workspaces (parent_workspace_id) where parent_workspace_id is not null;
comment on column public.workspaces.parent_workspace_id is 'Studio whose provider keys and budget this student workspace uses; null for a studio.';

-- ---------------------------------------------------------------------------
-- 2. Invitation list
-- ---------------------------------------------------------------------------
create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  studio_workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null unique check (email = lower(btrim(email)) and position('@' in email) > 1),
  display_name text check (char_length(display_name) <= 80),
  -- Hard cap per calendar month (UTC). 0 = the student can sign in but not spend.
  monthly_limit_usd numeric(12, 2) not null default 0 check (monthly_limit_usd >= 0),
  status text not null default 'active' check (status in ('active', 'blocked')),
  user_id uuid unique references auth.users(id) on delete cascade,
  workspace_id uuid unique references public.workspaces(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists students_studio_idx on public.students (studio_workspace_id, created_at desc);
create index if not exists students_created_by_idx on public.students (created_by) where created_by is not null;

drop trigger if exists students_touch on public.students;
create trigger students_touch before update on public.students for each row execute function public.touch_updated_at();

alter table public.students enable row level security;
revoke all on table public.students from public, anon, authenticated;
grant select, insert, update, delete on table public.students to service_role;
comment on table public.students is 'Students invited by a studio owner, with their monthly spending limit. Service role only.';

-- ---------------------------------------------------------------------------
-- 3. Accounts
-- ---------------------------------------------------------------------------
create or replace function private.enforce_allowed_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is null or not (
    exists (select 1 from private.allowed_emails a where a.email = lower(btrim(new.email)))
    or exists (select 1 from public.students s where s.email = lower(btrim(new.email)) and s.user_id is null and s.status = 'active')
  ) then
    raise exception 'sign-ups are closed for this studio'
      using errcode = '42501',
            hint = 'Only addresses in OWNER_EMAILS and invited students can get an account; a production deploy or the /setup page syncs the owner list.';
  end if;
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
  student public.students%rowtype;
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;

  -- An invited student gets a workspace of their own, never the studio's.
  select * into student from public.students s where s.email = lower(btrim(new.email)) and s.user_id is null for update;
  if found then
    insert into public.workspaces (slug, name, parent_workspace_id)
    values ('student-' || student.id::text, coalesce(nullif(btrim(student.display_name), ''), split_part(student.email, '@', 1)), student.studio_workspace_id)
    returning id into ws;
    insert into public.workspace_members (workspace_id, user_id, role) values (ws, new.id, 'member');
    update public.students set user_id = new.id, workspace_id = ws where id = student.id;
    return new;
  end if;

  select id into ws from public.workspaces where slug = 'default';
  if ws is null then
    insert into public.workspaces (slug, name) values ('default', 'Reflow Studio') returning id into ws;
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, new.id, case when (select count(*) from public.workspace_members where workspace_id = ws) = 0 then 'owner' else 'member' end)
  on conflict do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. No direct database access for students
-- ---------------------------------------------------------------------------
create or replace function public.is_workspace_member(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.workspace_members m
      join public.workspaces w on w.id = m.workspace_id
     where m.workspace_id = ws and m.user_id = auth.uid() and w.parent_workspace_id is null
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Budget accounting
-- ---------------------------------------------------------------------------

-- Same contract as in 0007. For a studio the figures now include its students;
-- for a student workspace nothing changes. Reservations are clamped per workspace.
create or replace function public.month_to_date_spend(p_workspace_id uuid, p_month_start timestamptz default null)
returns table (settled_usd numeric, reserved_usd numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(t.settled), 0)::numeric, coalesce(sum(t.reserved), 0)::numeric
  from (
    select
      coalesce(sum(l.amount_usd) filter (where l.entry_type = 'settlement'), 0) as settled,
      greatest(coalesce(sum(l.amount_usd) filter (where l.entry_type in ('reservation', 'release')), 0), 0) as reserved
    from public.ledger_entries l
    where l.workspace_id in (
        select p_workspace_id
        union all
        select w.id from public.workspaces w where w.parent_workspace_id = p_workspace_id
      )
      and l.created_at >= coalesce(p_month_start, date_trunc('month', now() at time zone 'utc') at time zone 'utc')
    group by l.workspace_id
  ) t;
$$;

-- Check the student's own limit (read here, never passed in) and the studio cap,
-- then insert the reservation. Serialised per studio with the lock reserve_budget()
-- uses, so parallel jobs of any student cannot overshoot either limit.
--   denied = null               : reserved (or nothing to reserve)
--   denied = 'student_blocked'  : the student is blocked
--   denied = 'student_limit'    : the student's monthly limit would be exceeded
--   denied = 'studio_budget'    : the studio cap would be exceeded
-- limit_usd / settled_usd / reserved_usd describe the limit that was hit, or the
-- student's (else the studio's) figures before this call.
create or replace function public.reserve_studio_budget(
  p_workspace_id uuid,
  p_generation_id uuid,
  p_amount_usd numeric,
  p_studio_cap_usd numeric default 0,
  p_provider public.provider_id default null,
  p_note text default null,
  p_month_start timestamptz default null
)
returns table (denied text, limit_usd numeric, settled_usd numeric, reserved_usd numeric, ledger_entry_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount numeric := round(greatest(coalesce(p_amount_usd, 0), 0), 6);
  v_parent uuid;
  v_studio uuid;
  v_status text;
  v_limit numeric;
  v_settled numeric;
  v_reserved numeric;
  v_studio_settled numeric;
  v_studio_reserved numeric;
  v_entry bigint;
begin
  if p_generation_id is not null and not exists (
    select 1 from public.generations g where g.id = p_generation_id and g.workspace_id = p_workspace_id
  ) then
    raise exception 'generation % does not belong to workspace %', p_generation_id, p_workspace_id using errcode = '22023';
  end if;

  select w.parent_workspace_id into v_parent from public.workspaces w where w.id = p_workspace_id;
  if not found then
    raise exception 'workspace % not found', p_workspace_id using errcode = '22023';
  end if;
  v_studio := coalesce(v_parent, p_workspace_id);
  perform pg_advisory_xact_lock(hashtextextended('reflow:budget:' || v_studio::text, 0));

  select m.settled_usd, m.reserved_usd into v_settled, v_reserved
    from public.month_to_date_spend(p_workspace_id, p_month_start) m;

  if v_parent is not null then
    select s.status, s.monthly_limit_usd into v_status, v_limit from public.students s where s.workspace_id = p_workspace_id;
    -- A student workspace without an active invitation never spends.
    if v_status is distinct from 'active' then
      return query select 'student_blocked'::text, coalesce(v_limit, 0), v_settled, v_reserved, null::bigint;
      return;
    end if;
    if v_amount > 0 and v_settled + v_reserved + v_amount > v_limit then
      return query select 'student_limit'::text, v_limit, v_settled, v_reserved, null::bigint;
      return;
    end if;
  else
    v_limit := nullif(greatest(coalesce(p_studio_cap_usd, 0), 0), 0);
  end if;

  if coalesce(p_studio_cap_usd, 0) > 0 then
    select m.settled_usd, m.reserved_usd into v_studio_settled, v_studio_reserved
      from public.month_to_date_spend(v_studio, p_month_start) m;
    if v_studio_settled + v_studio_reserved + v_amount > p_studio_cap_usd then
      return query select 'studio_budget'::text, p_studio_cap_usd, v_studio_settled, v_studio_reserved, null::bigint;
      return;
    end if;
  end if;

  if v_amount > 0 then
    insert into public.ledger_entries (workspace_id, generation_id, provider, entry_type, amount_usd, note)
    values (p_workspace_id, p_generation_id, p_provider, 'reservation', v_amount, coalesce(p_note, 'highest known candidate estimate including fallback'))
    returning id into v_entry;
  end if;

  return query select null::text, v_limit, v_settled, v_reserved, v_entry;
end;
$$;

-- This month's figures per student, for the owner's Students page. Failed jobs, which
-- include the ones a limit refused, are not counted as generations.
create or replace function public.studio_student_usage(p_studio_workspace_id uuid, p_month_start timestamptz default null)
returns table (student_id uuid, settled_usd numeric, reserved_usd numeric, generations bigint, last_generation_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, m.settled_usd, m.reserved_usd, g.total, g.last_at
  from public.students s
  cross join lateral public.month_to_date_spend(s.workspace_id, p_month_start) m
  cross join lateral (
    select
      count(*) filter (where x.state <> 'failed' and x.created_at >= coalesce(p_month_start, date_trunc('month', now() at time zone 'utc') at time zone 'utc')) as total,
      max(x.created_at) as last_at
    from public.generations x
    where x.workspace_id = s.workspace_id
  ) g
  where s.studio_workspace_id = p_studio_workspace_id;
$$;

create or replace function public.studio_schema_version()
returns integer
language sql
stable
set search_path = ''
as $$
  select 9;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke execute on function private.enforce_allowed_email() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.is_workspace_member(uuid) from public, anon;
grant execute on function public.is_workspace_member(uuid) to authenticated;
revoke execute on function public.month_to_date_spend(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.reserve_studio_budget(uuid, uuid, numeric, numeric, public.provider_id, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.studio_student_usage(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.studio_schema_version() from public, anon, authenticated;
grant execute on function public.month_to_date_spend(uuid, timestamptz) to service_role;
grant execute on function public.reserve_studio_budget(uuid, uuid, numeric, numeric, public.provider_id, text, timestamptz) to service_role;
grant execute on function public.studio_student_usage(uuid, timestamptz) to service_role;
grant execute on function public.studio_schema_version() to service_role;

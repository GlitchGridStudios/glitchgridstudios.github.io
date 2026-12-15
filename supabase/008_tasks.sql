-- GlitchGrid · 008 job roles, tasks, automations, payments per task type
--
-- Job roles (e.g. "Thumbnail editor") sit on top of a person's access level. Task types say
-- which role does them, whether they're reviewed and what they pay. Automations are
-- "when … then …" rules that run inside the database whenever the trigger happens.

-- ---------------------------------------------------------------- access levels: add Contributor
alter table public.workspace_members drop constraint if exists workspace_members_role_check;
alter table public.workspace_members add constraint workspace_members_role_check
  check (role in ('admin','production_manager','editor','contributor','member'));
alter table public.invites drop constraint if exists invites_role_check;
alter table public.invites add constraint invites_role_check
  check (role in ('admin','production_manager','editor','contributor','member'));

create or replace function public.can(ws uuid, perm text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text; o jsonb;
begin
  r := ws_role(ws);
  if r is null then return false; end if;
  if r in ('owner','admin') then return true; end if;
  select permissions into o from workspace_members where workspace_id = ws and user_id = auth.uid();
  if o ? perm then return (o->>perm)::boolean; end if;
  return case r
    when 'production_manager' then perm in ('ideas_view','ideas_create','ideas_approve','ideas_move',
      'projects_view','projects_edit','editing_manage','review','schedule_view','schedule_edit','payments_view',
      'tasks_manage','my_tasks')
    when 'member' then perm in ('ideas_view','ideas_create','ideas_approve','projects_view','schedule_view','my_tasks')
    when 'editor' then perm in ('my_edits','my_tasks')
    when 'contributor' then perm in ('my_tasks')
    else false end;
end $$;

-- ---------------------------------------------------------------- tables
create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default '#f0b25e',
  description text,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.member_roles (
  role_id uuid not null references public.roles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  primary key (role_id, user_id)
);
create table if not exists public.task_types (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default '#f0b25e',
  role_id uuid references public.roles(id) on delete set null,   -- who does it
  needs_review boolean not null default true,
  pay_rate numeric not null default 0,                            -- per task
  pay_rate_short numeric,                                         -- per task on a Short (blank = same)
  instructions text,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  task_type_id uuid references public.task_types(id) on delete set null,
  title text not null,
  status text not null default 'todo' check (status in ('todo','in_progress','review','changes','done')),
  assignee uuid references public.profiles(id) on delete set null,
  due_date date,
  notes text,                     -- instructions for this task
  result text,                    -- what was delivered: text, links, images
  submitted_at timestamptz,
  date_completed date,
  amount numeric,                 -- pay for this task (set when done; can be changed)
  pay_month text,                 -- pay it in this month instead of the month it was done
  payment_id uuid references public.payments(id) on delete set null,
  payment_month text,
  automation_id uuid,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_ws_idx on public.tasks (workspace_id, status);
create index if not exists tasks_project_idx on public.tasks (project_id);
create index if not exists tasks_assignee_idx on public.tasks (assignee);

create table if not exists public.automations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  enabled boolean not null default true,
  trigger jsonb not null,          -- {"type":"stage","stage":"@done","format":"Long","channel_id":null,"task_type_id":null}
  actions jsonb not null default '[]',   -- [{"type":"create_task","task_type_id":…,"due_days":2}, {"type":"notify","message":…}, {"type":"move_stage","stage":…}]
  sort int not null default 0,
  created_at timestamptz not null default now()
);

alter table public.comments add column if not exists task_id uuid references public.tasks(id) on delete cascade;
alter table public.comments drop constraint if exists comments_check;
alter table public.comments add constraint comments_check check (num_nonnulls(idea_id, project_id, task_id) = 1);
alter table public.activity add column if not exists task_id uuid references public.tasks(id) on delete cascade;
alter table public.payments
  add column if not exists task_type_id uuid references public.task_types(id) on delete set null,
  add column if not exists payee uuid references public.profiles(id) on delete set null;

-- ---------------------------------------------------------------- who can see what
create or replace function public.has_task_on(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from tasks t where t.project_id = p and t.assignee = auth.uid())
$$;

-- People see a project if they can see projects, it's their edit, or they have a task on it.
create or replace function public.can_see_project(p public.projects) returns boolean
language sql stable security definer set search_path = public as $$
  select (can(p.workspace_id, 'projects_view') and can_see_channel(p.channel_id))
      or (p.assigned_editor = auth.uid() and not p.paused
          and p.stage in ('Ready to Edit','Editing','QC','Revisions','Awaiting Shorts','Ready to Upload','Scheduled','Completed'))
      or (not p.paused and has_task_on(p.id))
$$;

alter table public.roles enable row level security;
alter table public.member_roles enable row level security;
alter table public.task_types enable row level security;
alter table public.tasks enable row level security;
alter table public.automations enable row level security;

do $$ begin
  execute 'drop policy if exists roles_read on public.roles';
  execute 'drop policy if exists roles_write on public.roles';
  execute 'drop policy if exists member_roles_read on public.member_roles';
  execute 'drop policy if exists member_roles_write on public.member_roles';
  execute 'drop policy if exists task_types_read on public.task_types';
  execute 'drop policy if exists task_types_write on public.task_types';
  execute 'drop policy if exists tasks_read on public.tasks';
  execute 'drop policy if exists tasks_write on public.tasks';
  execute 'drop policy if exists automations_read on public.automations';
  execute 'drop policy if exists automations_write on public.automations';
end $$;
create policy roles_read on public.roles for select using (ws_role(workspace_id) is not null);
create policy roles_write on public.roles for all using (ws_role(workspace_id) in ('owner','admin')) with check (ws_role(workspace_id) in ('owner','admin'));
create policy member_roles_read on public.member_roles for select using (ws_role(workspace_id) is not null);
create policy member_roles_write on public.member_roles for all using (ws_role(workspace_id) in ('owner','admin')) with check (ws_role(workspace_id) in ('owner','admin'));
create policy task_types_read on public.task_types for select using (ws_role(workspace_id) is not null);
create policy task_types_write on public.task_types for all using (ws_role(workspace_id) in ('owner','admin')) with check (ws_role(workspace_id) in ('owner','admin'));
create policy tasks_read on public.tasks for select using (
  assignee = auth.uid() or can(workspace_id, 'tasks_manage') or can(workspace_id, 'projects_view'));
create policy tasks_write on public.tasks for all using (can(workspace_id, 'tasks_manage')) with check (can(workspace_id, 'tasks_manage'));
create policy automations_read on public.automations for select using (ws_role(workspace_id) is not null);
create policy automations_write on public.automations for all using (ws_role(workspace_id) in ('owner','admin')) with check (ws_role(workspace_id) in ('owner','admin'));

-- Comments on tasks: the task's person and anyone who manages tasks.
drop policy if exists comments_read_tasks on public.comments;
create policy comments_read_tasks on public.comments for select using (
  task_id is not null and exists (select 1 from tasks t where t.id = task_id and (t.assignee = auth.uid() or can(t.workspace_id, 'tasks_manage') or can(t.workspace_id, 'projects_view'))));

-- The task's person can see its history.
drop policy if exists activity_read_tasks on public.activity;
create policy activity_read_tasks on public.activity for select using (
  task_id is not null and exists (select 1 from tasks t where t.id = task_id and t.assignee = auth.uid()));

-- ---------------------------------------------------------------- helpers
-- Who gets a new task for a role: the person in that role with the fewest open tasks.
create or replace function public.pick_assignee(p_role uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select mr.user_id from member_roles mr
   where mr.role_id = p_role
   order by (select count(*) from tasks t where t.assignee = mr.user_id and t.status <> 'done'), mr.user_id
   limit 1
$$;

create or replace function public.task_rate(t public.tasks) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(case when p.format = 'Short' and tt.pay_rate_short is not null then tt.pay_rate_short else tt.pay_rate end, 0)
    from task_types tt left join projects p on p.id = t.project_id
   where tt.id = t.task_type_id
$$;

create or replace function public.log_task(t public.tasks, act text, det jsonb default '{}') returns void
language sql security definer set search_path = public as $$
  insert into activity (workspace_id, project_id, task_id, actor, action, detail)
  values (t.workspace_id, t.project_id, t.id, auth.uid(), act,
          det || jsonb_build_object('task', t.title, 'type', (select name from task_types where id = t.task_type_id), 'assignee', t.assignee));
$$;

-- ---------------------------------------------------------------- automations
-- Runs every enabled automation of a workspace whose trigger matches the event.
-- Events: 'stage' (a video or Short moved stage; ctx.stage/ctx.from), 'edit_approved', 'uploaded',
-- 'created' (a new project in the pipeline), 'task_review', 'task_done' (ctx.task_type_id).
create or replace function public.run_automations(p_ws uuid, p_event text, p_project uuid, p_task uuid, p_ctx jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare
  a automations; pr projects; act jsonb; tt task_types; tg jsonb; st text; t tasks; newid uuid;
  depth int := coalesce(nullif(current_setting('gg.auto_depth', true), '')::int, 0);
begin
  if depth >= 3 then return; end if;                 -- automations can set off others, but not forever
  perform set_config('gg.auto_depth', (depth + 1)::text, true);
  if p_project is not null then select * into pr from projects where id = p_project; end if;
  if p_task is not null then select * into t from tasks where id = p_task; end if;
  for a in select * from automations where workspace_id = p_ws and enabled and trigger->>'type' = p_event order by sort, created_at loop
    tg := a.trigger;
    -- stage triggers: a specific stage, or "@done" = arriving in the Completed group
    if p_event = 'stage' then
      st := tg->>'stage';
      if st = '@done' then
        if not (p_ctx->>'stage' in ('Ready to Upload','Scheduled','Completed') and coalesce(p_ctx->>'from','') not in ('Ready to Upload','Scheduled','Completed')) then continue; end if;
      elsif st is not null and st <> '' and st <> p_ctx->>'stage' then continue;
      end if;
    end if;
    if coalesce(tg->>'format', 'any') <> 'any' and (pr.id is null or pr.format <> tg->>'format') then continue; end if;
    if coalesce(tg->>'channel_id', '') <> '' and (pr.id is null or pr.channel_id::text <> tg->>'channel_id') then continue; end if;
    if p_event in ('task_done','task_review') and coalesce(tg->>'task_type_id', '') <> '' and coalesce(t.task_type_id::text, '') <> tg->>'task_type_id' then continue; end if;

    for act in select * from jsonb_array_elements(a.actions) loop
      if act->>'type' = 'create_task' then
        select * into tt from task_types where id = (act->>'task_type_id')::uuid and workspace_id = p_ws;
        if tt.id is null then continue; end if;
        if pr.id is not null and exists (select 1 from tasks x where x.project_id = pr.id and x.task_type_id = tt.id) then continue; end if;
        insert into tasks (workspace_id, project_id, task_type_id, title, assignee, due_date, notes, automation_id)
        values (p_ws, pr.id, tt.id, tt.name || coalesce(' · ' || pr.code, ''),
                case when nullif(act->>'assignee', '') is not null then (act->>'assignee')::uuid
                     when tt.role_id is not null then pick_assignee(tt.role_id) end,
                case when nullif(act->>'due_days', '') is not null then current_date + (act->>'due_days')::int end,
                tt.instructions, a.id)
        returning id into newid;
        perform log_task((select x from tasks x where x.id = newid), 'task created', jsonb_build_object('auto', a.name));
      elsif act->>'type' = 'notify' then
        insert into activity (workspace_id, project_id, task_id, action, detail)
        values (p_ws, pr.id, t.id, 'automation alert', jsonb_build_object('message', act->>'message', 'auto', a.name,
                'code', pr.code, 'title', pr.title, 'task', t.title));
      elsif act->>'type' = 'move_stage' and pr.id is not null and nullif(act->>'stage', '') is not null then
        update projects set stage = act->>'stage' where id = pr.id and stage <> act->>'stage';
      end if;
    end loop;
  end loop;
  perform set_config('gg.auto_depth', depth::text, true);
end $$;
revoke all on function public.run_automations(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;

-- Project events → automations
create or replace function public.projects_automations() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform run_automations(new.workspace_id, 'created', new.id, null, '{}');
    return new;
  end if;
  if new.stage is distinct from old.stage then
    perform run_automations(new.workspace_id, 'stage', new.id, null, jsonb_build_object('stage', new.stage, 'from', old.stage));
  end if;
  if new.edit_status = 'complete' and old.edit_status is distinct from 'complete' then
    perform run_automations(new.workspace_id, 'edit_approved', new.id, null, '{}');
  end if;
  if new.uploaded_on is not null and old.uploaded_on is null then
    perform run_automations(new.workspace_id, 'uploaded', new.id, null, '{}');
  end if;
  return new;
end $$;
drop trigger if exists projects_z_automations on public.projects;
create trigger projects_z_automations after insert or update on public.projects
  for each row execute function public.projects_automations();

-- ---------------------------------------------------------------- task flow
-- start → (submit) → review → done, or changes → submit again. Tasks that don't need review go straight to done.
create or replace function public.task_set_status(p_task uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare t tasks; tt task_types; mgr boolean; mine boolean; nxt text;
begin
  select * into t from tasks where id = p_task;
  if t.id is null then raise exception 'Task not found.'; end if;
  select * into tt from task_types where id = t.task_type_id;
  mgr := can(t.workspace_id, 'tasks_manage');
  mine := t.assignee = auth.uid();
  if not (mgr or mine) then raise exception 'This isn''t your task.'; end if;
  nxt := p_status;
  if p_status = 'in_progress' then null;
  elsif p_status = 'review' then
    if coalesce(tt.needs_review, false) = false then nxt := 'done'; end if;
  elsif p_status in ('done','changes','todo') then
    if not mgr and not (p_status = 'done' and coalesce(tt.needs_review, false) = false) then
      raise exception 'Only someone who manages tasks can do that.'; end if;
  else raise exception 'Unknown status.'; end if;
  if p_status = 'changes' and coalesce(trim(p_note), '') = '' then raise exception 'Say what needs changing.'; end if;

  update tasks set status = nxt, updated_at = now(),
    submitted_at = case when p_status = 'review' then now() else submitted_at end,
    date_completed = case when nxt = 'done' then coalesce(date_completed, current_date) else null end,
    amount = case when nxt = 'done' then coalesce(amount, task_rate(t)) else amount end
   where id = t.id returning * into t;
  if coalesce(trim(p_note), '') <> '' then
    insert into comments (workspace_id, task_id, author, kind, body)
    values (t.workspace_id, t.id, auth.uid(), case when p_status = 'changes' then 'feedback' else 'comment' end, trim(p_note));
  end if;
  perform log_task(t, case nxt when 'in_progress' then 'task started' when 'review' then 'task submitted'
    when 'done' then 'task done' when 'changes' then 'task changes' else 'task reopened' end);
  if nxt = 'review' then perform run_automations(t.workspace_id, 'task_review', t.project_id, t.id, '{}'); end if;
  if nxt = 'done' then perform run_automations(t.workspace_id, 'task_done', t.project_id, t.id, '{}'); end if;
end $$;

-- The person doing the task saves what they made (text, links, images).
create or replace function public.task_save_result(p_task uuid, p_result text) returns void
language plpgsql security definer set search_path = public as $$
declare t tasks;
begin
  select * into t from tasks where id = p_task;
  if t.id is null or not (t.assignee = auth.uid() or can(t.workspace_id, 'tasks_manage')) then raise exception 'This isn''t your task.'; end if;
  update tasks set result = p_result, updated_at = now() where id = t.id;
end $$;

create or replace function public.add_task_comment(p_task uuid, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare t tasks;
begin
  select * into t from tasks where id = p_task;
  if t.id is null or not (t.assignee = auth.uid() or can(t.workspace_id, 'tasks_manage') or can(t.workspace_id, 'projects_view')) then raise exception 'Task not found.'; end if;
  if coalesce(trim(p_body), '') = '' then raise exception 'Write a comment first.'; end if;
  insert into comments (workspace_id, task_id, author, body) values (t.workspace_id, t.id, auth.uid(), trim(p_body));
end $$;

-- ---------------------------------------------------------------- task payments
-- Pays one person for one task type in one month; returns what the PDF needs.
create or replace function public.finalise_task_payment(p_ws uuid, p_type uuid, p_month text, p_payee uuid, p_reference text, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pay payments; items jsonb; total numeric; n int; tname text;
begin
  if not can(p_ws, 'payments_edit') then raise exception 'You can''t finalise payments here.'; end if;
  if coalesce(trim(p_reference), '') = '' then raise exception 'Add the payment reference.'; end if;
  select name into tname from task_types where id = p_type and workspace_id = p_ws;
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'code', p.code, 'title', coalesce(p.title, t.title), 'task', t.title,
           'format', p.format, 'completed', t.date_completed, 'due', coalesce(t.amount, task_rate(t))) order by t.date_completed, p.code), '[]'::jsonb),
         coalesce(sum(coalesce(t.amount, task_rate(t))), 0), count(*)
    into items, total, n
    from tasks t left join projects p on p.id = t.project_id
   where t.workspace_id = p_ws and t.task_type_id = p_type and t.status = 'done' and t.payment_id is null
     and t.assignee is not distinct from p_payee
     and coalesce(t.pay_month, to_char(t.date_completed, 'YYYY-MM')) = p_month;
  if n = 0 then raise exception 'There''s nothing to pay for in this month.'; end if;
  insert into payments (workspace_id, period, month, project_count, invoice_total, invoice_currency, gbp_amount,
                        status, paid_on, reference, notes, sort, details, task_type_id, payee)
  values (p_ws, to_char(to_date(p_month || '-01', 'YYYY-MM-DD'), 'Mon-YY'), p_month, n, total, 'GBP', total, 'Completed', current_date,
          trim(p_reference), nullif(trim(coalesce(p_notes, '')), ''),
          coalesce((select max(sort) + 1 from payments where workspace_id = p_ws), 0), items, p_type, p_payee)
  returning * into pay;
  update tasks t set payment_id = pay.id, payment_month = p_month, amount = (x->>'due')::numeric
    from jsonb_array_elements(items) x where t.id = (x->>'id')::uuid;
  return to_jsonb(pay) || jsonb_build_object('task_type', tname);
end $$;

-- Deleting a task payment puts its tasks back to be paid.
create or replace function public.payments_unlink() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update projects set payment_id = null, payment_month = null where payment_id = old.id;
  update tasks set payment_id = null, payment_month = null where payment_id = old.id;
  return old;
end $$;

-- ---------------------------------------------------------------- what the app is told about access
create or replace function public.my_access(ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text; perms jsonb := '{}'; k text; chans uuid[]; rids jsonb;
begin
  r := ws_role(ws);
  if r is null then return null; end if;
  foreach k in array array['ideas_view','ideas_create','ideas_approve','ideas_move','projects_view','projects_edit',
    'editing_manage','review','schedule_view','schedule_edit','payments_view','payments_edit',
    'finoggin_view','finoggin_edit','my_edits','my_tasks','tasks_manage'] loop
    perms := perms || jsonb_build_object(k, can(ws, k));
  end loop;
  select channel_ids into chans from workspace_members where workspace_id = ws and user_id = auth.uid();
  select coalesce(jsonb_agg(role_id), '[]'::jsonb) into rids from member_roles where workspace_id = ws and user_id = auth.uid();
  return jsonb_build_object('role', r, 'perms', perms, 'channel_ids', to_jsonb(chans),
    'admin', r in ('owner','admin'), 'app_owner', is_app_owner(), 'job_roles', rids);
end $$;

revoke all on function public.task_set_status(uuid, text, text) from public, anon;
revoke all on function public.task_save_result(uuid, text) from public, anon;
revoke all on function public.add_task_comment(uuid, text) from public, anon;
revoke all on function public.finalise_task_payment(uuid, uuid, text, uuid, text, text) from public, anon;
grant execute on function public.task_set_status(uuid, text, text) to authenticated;
grant execute on function public.task_save_result(uuid, text) to authenticated;
grant execute on function public.add_task_comment(uuid, text) to authenticated;
grant execute on function public.finalise_task_payment(uuid, uuid, text, uuid, text, text) to authenticated;
grant select, insert, update, delete on public.roles, public.member_roles, public.task_types, public.tasks, public.automations to authenticated;
revoke all on public.roles, public.member_roles, public.task_types, public.tasks, public.automations from anon;

do $$ begin
  begin alter publication supabase_realtime add table public.tasks; exception when others then null; end;
end $$;

-- ---------------------------------------------------------------- GlitchGrid: thumbnails, set up and ready
-- A "Thumbnail editor" role (you, for now), a reviewed "Thumbnail" task, and an automation:
-- when a long video reaches Completed, a Thumbnail task is made and given to the thumbnail editor.
do $$
declare ws uuid := 'a0000000-0000-4000-8000-000000000001'; rid uuid; tid uuid; me uuid;
begin
  if not exists (select 1 from workspaces where id = ws) then return; end if;
  if exists (select 1 from roles where workspace_id = ws and name = 'Thumbnail editor') then return; end if;
  insert into roles (workspace_id, name, color, description) values (ws, 'Thumbnail editor', '#f0b25e', 'Makes the thumbnails for each video.') returning id into rid;
  select id into me from profiles where lower(email) = 'joashh@glitchgridstudios.co.uk';
  if me is not null then insert into member_roles (role_id, user_id, workspace_id) values (rid, me, ws); end if;
  insert into task_types (workspace_id, name, color, role_id, needs_review, pay_rate, instructions)
  values (ws, 'Thumbnail', '#f0b25e', rid, true, 0, 'Make the thumbnail and add it here (and any alternatives) before submitting.') returning id into tid;
  insert into automations (workspace_id, name, trigger, actions)
  values (ws, 'Thumbnail when a video is completed', jsonb_build_object('type', 'stage', 'stage', '@done', 'format', 'Long'),
          jsonb_build_array(jsonb_build_object('type', 'create_task', 'task_type_id', tid, 'due_days', 2)));
end $$;

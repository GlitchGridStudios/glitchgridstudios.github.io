-- GlitchGrid · 010 notifications
--
-- The bell in the app, push to phones and computers, and each person's settings.
-- Notifications are made inside the database from the activity log, comments and task
-- assignments, so they appear however the change was made. Push is sent by the "push"
-- Edge Function, which the database calls for each new notification that should be pushed.

-- ---------------------------------------------------------------- tables
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  kind text not null,              -- assigned, review, changes, approved, comments, live, automation
  title text not null,
  body text,
  project_id uuid references public.projects(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete cascade,
  idea_id uuid references public.ideas(id) on delete cascade,
  actor uuid references public.profiles(id) on delete set null,
  push boolean not null default false,
  pushed_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on public.notifications (user_id) where read_at is null;

-- {"assigned":"all"|"bell"|"off", ...}; anything missing means "all" (bell and push).
create table if not exists public.notification_prefs (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  prefs jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now(),
  last_ok timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- The push key pair. Made by the push Edge Function on its first run; only the server can read it
-- (row level security is on with no policies). The public half is handed to the app by that function.
create table if not exists public.push_keys (
  id int primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);
alter table public.push_keys enable row level security;
revoke all on public.push_keys from anon, authenticated;

alter table public.notifications enable row level security;
alter table public.notification_prefs enable row level security;
alter table public.push_subscriptions enable row level security;
drop policy if exists notifications_read on public.notifications;
drop policy if exists notifications_delete on public.notifications;
drop policy if exists notification_prefs_own on public.notification_prefs;
drop policy if exists push_subscriptions_read on public.push_subscriptions;
create policy notifications_read on public.notifications for select using (user_id = auth.uid());
create policy notifications_delete on public.notifications for delete using (user_id = auth.uid());
create policy notification_prefs_own on public.notification_prefs for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy push_subscriptions_read on public.push_subscriptions for select using (user_id = auth.uid());

do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when others then null; end $$;

-- ---------------------------------------------------------------- who is who
-- Like can(), but for any person. The app owner counts in workspaces they made.
create or replace function public.user_can(ws uuid, u uuid, perm text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text; o jsonb;
begin
  select role, permissions into r, o from workspace_members where workspace_id = ws and user_id = u;
  if r is null then
    return exists (select 1 from workspaces w join profiles p on p.id = u
                    where w.id = ws and w.created_by = u and p.is_app_owner);
  end if;
  if r = 'admin' then return true; end if;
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

-- Everyone in a workspace who has a permission (and, if given, can see that channel).
create or replace function public.people_with(ws uuid, perm text, ch uuid default null) returns setof uuid
language sql stable security definer set search_path = public as $$
  select m.user_id from workspace_members m
   where m.workspace_id = ws and user_can(ws, m.user_id, perm)
     and (ch is null or m.role = 'admin' or m.channel_ids is null or ch = any(m.channel_ids))
  union
  select w.created_by from workspaces w join profiles p on p.id = w.created_by
   where w.id = ws and p.is_app_owner
$$;

-- ---------------------------------------------------------------- making one
create or replace function public.notify_user(p_user uuid, p_ws uuid, p_kind text, p_title text, p_body text,
  p_project uuid default null, p_task uuid default null, p_idea uuid default null, p_actor uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare pref text;
begin
  if p_user is null or p_user is not distinct from p_actor then return; end if;
  if not exists (select 1 from profiles where id = p_user) then return; end if;
  select prefs->>p_kind into pref from notification_prefs where user_id = p_user;
  pref := coalesce(pref, 'all');
  if pref = 'off' then return; end if;
  -- the same thing twice in a row (e.g. two automations) only shows once
  if exists (select 1 from notifications where user_id = p_user and title = p_title
              and coalesce(project_id::text, '') = coalesce(p_project::text, '')
              and coalesce(task_id::text, '') = coalesce(p_task::text, '')
              and created_at > now() - interval '1 minute') then return; end if;
  insert into notifications (user_id, workspace_id, kind, title, body, project_id, task_id, idea_id, actor, push)
  values (p_user, p_ws, p_kind, left(p_title, 200), left(p_body, 400), p_project, p_task, p_idea, p_actor, pref = 'all');
end $$;

-- ---------------------------------------------------------------- from the activity log
create or replace function public.activity_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  d jsonb := new.detail; p projects; i ideas; t tasks; u uuid; who text; pn text; tn text; tgt text; fb text;
begin
  if new.project_id is not null then select * into p from projects where id = new.project_id; end if;
  if new.idea_id is not null then select * into i from ideas where id = new.idea_id; end if;
  if new.task_id is not null then select * into t from tasks where id = new.task_id; end if;
  who := coalesce((select coalesce(display_name, email) from profiles where id = new.actor), 'Someone');
  pn := case when p.id is not null then p.code || ' · ' || p.title end;
  tn := coalesce(t.title, d->>'task', 'A task');

  if new.action = 'moved' and d->>'to' = 'pending' and i.id is not null then
    for u in select people_with(new.workspace_id, 'ideas_approve', i.channel_id) loop
      perform notify_user(u, new.workspace_id, 'review', 'Idea waiting for approval', i.title, null, null, i.id, new.actor);
    end loop;
  elsif new.action = 'replied to feedback' and i.id is not null then
    for u in select people_with(new.workspace_id, 'ideas_approve', i.channel_id) loop
      perform notify_user(u, new.workspace_id, 'review', who || ' updated an idea after feedback', i.title, null, null, i.id, new.actor);
    end loop;
  elsif new.action = 'sent to pipeline' and i.id is not null then
    perform notify_user(i.created_by, new.workspace_id, 'approved', 'Your idea is in the pipeline', coalesce(pn, i.title), p.id, null, null, new.actor);
  elsif new.action in ('handed to editor', 'editor changed') and p.id is not null
        and p.stage not in ('Ready to Record', 'Awaiting Footage') then
    perform notify_user(nullif(d->>'editor', '')::uuid, new.workspace_id, 'assigned', 'Ready for you to edit', pn, p.id, null, null, new.actor);
  elsif new.action = 'pending_review' and p.id is not null then
    for u in select people_with(new.workspace_id, 'review', p.channel_id) loop
      perform notify_user(u, new.workspace_id, 'review', 'Edit ready to review', pn || ' · from ' || who, p.id, null, null, new.actor);
    end loop;
  elsif new.action = 'requested adjustments' and p.id is not null then
    perform notify_user(p.assigned_editor, new.workspace_id, 'changes', 'Adjustments asked for',
      pn || coalesce(' · ' || (d->>'count') || ' to do', ''), p.id, null, null, new.actor);
  elsif new.action = 'approved edit' and p.id is not null then
    perform notify_user(p.assigned_editor, new.workspace_id, 'approved', 'Your edit was approved', pn, p.id, null, null, new.actor);
  elsif new.action = 'task submitted' and t.id is not null then
    for u in select people_with(new.workspace_id, 'tasks_manage') loop
      perform notify_user(u, new.workspace_id, 'review', 'Task ready to review', tn || ' · from ' || who, t.project_id, t.id, null, new.actor);
    end loop;
  elsif new.action = 'task changes' and t.id is not null then
    select body into fb from comments where task_id = t.id and kind = 'feedback' order by created_at desc limit 1;
    perform notify_user(t.assignee, new.workspace_id, 'changes', 'Changes asked for', tn || coalesce(': ' || fb, ''), t.project_id, t.id, null, new.actor);
  elsif new.action = 'task done' and t.id is not null then
    perform notify_user(t.assignee, new.workspace_id, 'approved', 'Task approved', tn, t.project_id, t.id, null, new.actor);
  elsif new.action = 'uploaded' and p.id is not null then
    perform notify_user(p.assigned_editor, new.workspace_id, 'live', 'Your video is live', pn, p.id, null, null, new.actor);
    for u in select distinct assignee from tasks where project_id = p.id and assignee is not null loop
      perform notify_user(u, new.workspace_id, 'live', 'A video you worked on is live', pn, p.id, null, null, new.actor);
    end loop;
  elsif new.action = 'automation alert' and jsonb_typeof(d->'to') = 'array' then
    for tgt in select jsonb_array_elements_text(d->'to') loop
      for u in
        select case
          when tgt = 'editor' then p.assigned_editor
          when tgt = 'assignee' then t.assignee
          when tgt like 'user:%' then nullif(substr(tgt, 6), '')::uuid
        end
        union select x from people_with(new.workspace_id, 'tasks_manage') x where tgt = 'managers'
        union select m.user_id from workspace_members m where tgt = 'admins' and m.workspace_id = new.workspace_id and m.role = 'admin'
        union select w.created_by from workspaces w where tgt = 'admins' and w.id = new.workspace_id
        union select mr.user_id from member_roles mr where tgt like 'role:%' and mr.workspace_id = new.workspace_id and mr.role_id::text = substr(tgt, 6)
      loop
        perform notify_user(u, new.workspace_id, 'automation', coalesce(nullif(d->>'message', ''), d->>'auto', 'Automation'),
          coalesce(pn, tn), p.id, t.id, null, null);
      end loop;
    end loop;
  end if;
  return null;
exception when others then
  raise warning 'notification skipped: %', sqlerrm;   -- a notification problem never blocks the work itself
  return null;
end $$;
drop trigger if exists activity_notify on public.activity;
create trigger activity_notify after insert on public.activity for each row execute function public.activity_notify();

-- ---------------------------------------------------------------- comments
-- The item's person and anyone who commented before. Change requests on tasks are covered by
-- "Changes asked for", so they don't send a second one here.
create or replace function public.comment_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare p projects; i ideas; t tasks; who text; ttl text; what text; u uuid;
begin
  who := coalesce((select coalesce(display_name, email) from profiles where id = new.author), 'Someone');
  if new.task_id is not null then
    if new.kind = 'feedback' then return null; end if;
    select * into t from tasks where id = new.task_id;
    what := t.title;
    for u in select t.assignee union select t.created_by
             union select author from comments where task_id = t.id and id <> new.id loop
      perform notify_user(u, new.workspace_id, 'comments', who || ' commented on a task', what || ': ' || new.body, t.project_id, t.id, null, new.author);
    end loop;
  elsif new.project_id is not null then
    select * into p from projects where id = new.project_id;
    what := p.code || ' · ' || p.title;
    for u in select case when p.stage not in ('Ready to Record', 'Awaiting Footage') then p.assigned_editor end
             union select author from comments where project_id = p.id and id <> new.id loop
      perform notify_user(u, new.workspace_id, 'comments', who || ' commented', what || ': ' || new.body, p.id, null, null, new.author);
    end loop;
  elsif new.idea_id is not null then
    select * into i from ideas where id = new.idea_id;
    ttl := case when new.kind = 'feedback' then who || ' left feedback on an idea' else who || ' commented on an idea' end;
    for u in select i.created_by union select author from comments where idea_id = i.id and id <> new.id loop
      perform notify_user(u, new.workspace_id, 'comments', ttl, i.title || ': ' || new.body, null, null, i.id, new.author);
    end loop;
  end if;
  return null;
exception when others then
  raise warning 'notification skipped: %', sqlerrm;
  return null;
end $$;
drop trigger if exists comment_notify on public.comments;
create trigger comment_notify after insert on public.comments for each row execute function public.comment_notify();

-- ---------------------------------------------------------------- task given to someone
create or replace function public.task_assign_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr projects; due text;
begin
  if new.assignee is null or (tg_op = 'UPDATE' and new.assignee is not distinct from old.assignee) then return null; end if;
  if new.status = 'done' then return null; end if;
  if new.project_id is not null then select * into pr from projects where id = new.project_id; end if;
  due := case when new.due_date is not null then ' · due ' || to_char(new.due_date, 'FMDD Mon') else '' end;
  perform notify_user(new.assignee, new.workspace_id, 'assigned', 'New task for you',
    new.title || due, new.project_id, new.id, null,
    case when new.automation_id is not null then null else auth.uid() end);
  return null;
exception when others then
  raise warning 'notification skipped: %', sqlerrm;
  return null;
end $$;
drop trigger if exists task_assign_notify on public.tasks;
create trigger task_assign_notify after insert or update of assignee on public.tasks for each row execute function public.task_assign_notify();

-- ---------------------------------------------------------------- push
-- Push is sent by the "push" Edge Function. A Supabase Database Webhook ("push-notifications",
-- set up in the dashboard: notifications · INSERT → Edge Function push, with the service key
-- header) calls it for each new notification; it skips ones that shouldn't be pushed.
drop trigger if exists notification_push on public.notifications;
drop function if exists public.notification_push();

-- The public half of the push key, for the app to turn push on for a device.
create or replace function public.push_public_key() returns text
language sql stable security definer set search_path = public as $$
  select public_key from push_keys where id = 1
$$;
revoke all on function public.push_public_key() from public, anon;
grant execute on function public.push_public_key() to authenticated;

do $$ begin
  create extension if not exists pg_net;
exception when others then raise notice 'pg_net not available here: push is off'; end $$;

-- ---------------------------------------------------------------- app functions
-- Opening the bell marks everything read (or just the ones given).
create or replace function public.mark_notifications_read(p_ids uuid[] default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.clear_notifications() returns void
language sql security definer set search_path = public as $$
  delete from notifications where user_id = auth.uid() and read_at is not null;
$$;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_device text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  insert into push_subscriptions (endpoint, user_id, p256dh, auth, device)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_device, 80))
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
    device = coalesce(excluded.device, push_subscriptions.device);
end $$;

create or replace function public.remove_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- "Send a test" in notification settings.
create or replace function public.send_test_notification() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  delete from notifications where user_id = auth.uid() and kind = 'test';
  perform notify_user(auth.uid(), null, 'test', 'Test notification', 'Notifications are working on this account.');
end $$;
revoke all on function public.send_test_notification() from public, anon;
grant execute on function public.send_test_notification() to authenticated;

-- Old notifications tidy themselves away after 60 days.
create or replace function public.prune_notifications() returns void
language sql security definer set search_path = public as $$
  delete from notifications where created_at < now() - interval '60 days';
$$;

revoke all on function public.user_can(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.people_with(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.notify_user(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.prune_notifications() from public, anon, authenticated;
revoke all on function public.mark_notifications_read(uuid[]) from public, anon;
revoke all on function public.clear_notifications() from public, anon;
revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.mark_notifications_read(uuid[]) to authenticated;
grant execute on function public.clear_notifications() to authenticated;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;
grant select, delete on public.notifications to authenticated;
grant select, insert, update, delete on public.notification_prefs to authenticated;
grant select on public.push_subscriptions to authenticated;

-- ---------------------------------------------------------------- automations: "Notify someone"
-- The notify step now says who gets it ("to": editor, assignee, managers, admins, role:<id>, user:<id>)
-- and whether it also goes to Discord. Old steps without "to" stay Discord-only, as before.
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
        if not (is_done_stage(p_ws, p_ctx->>'stage') and not is_done_stage(p_ws, coalesce(p_ctx->>'from',''))) then continue; end if;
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
                'code', pr.code, 'title', pr.title, 'task', t.title,
                'to', coalesce(act->'to', '[]'::jsonb), 'discord', coalesce((act->>'discord')::boolean, not (act ? 'to'))));
      elsif act->>'type' = 'move_stage' and pr.id is not null and nullif(act->>'stage', '') is not null then
        update projects set stage = act->>'stage' where id = pr.id and stage <> act->>'stage';
      end if;
    end loop;
  end loop;
  perform set_config('gg.auto_depth', depth::text, true);
end $$;
revoke all on function public.run_automations(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;

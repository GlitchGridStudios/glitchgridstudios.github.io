-- GlitchGrid · 009 custom workspaces: their own item types, board columns, stages and tags
--
-- workspaces.settings.kind = 'video' (the GlitchGrid setup, the default) or 'custom'.
-- A custom workspace keeps its setup in settings:
--   types:    [{"name":"Task","color":"#8b7cf6"}]
--   pipeline: {"columns":[{"key":"todo","label":"To do","done":false}, …],
--              "stages":[{"name":"To do","column":"todo"}, …]}
-- Any workspace can have tags: settings.tags = [{"name":"Urgent","color":"#f08a97"}].

alter table public.projects drop constraint if exists projects_stage_check;
alter table public.projects drop constraint if exists projects_format_check;
alter table public.ideas drop constraint if exists ideas_format_check;
alter table public.projects add column if not exists tags text[] not null default '{}';

create or replace function public.ws_kind(ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select settings->>'kind' from workspaces where id = ws), 'video')
$$;

-- Is this stage one where the work counts as finished?
create or replace function public.is_done_stage(ws uuid, st text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare s jsonb;
begin
  if st is null or st = '' then return false; end if;
  select settings into s from workspaces where id = ws;
  if coalesce(s->>'kind', 'video') <> 'custom' then return st in ('Ready to Upload','Scheduled','Completed'); end if;
  return exists (
    select 1 from jsonb_array_elements(coalesce(s->'pipeline'->'stages', '[]')) x
      join jsonb_array_elements(coalesce(s->'pipeline'->'columns', '[]')) c on c->>'key' = x->>'column'
     where x->>'name' = st and coalesce((c->>'done')::boolean, false));
end $$;

create or replace function public.first_stage(ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when ws_kind(ws) = 'custom'
    then coalesce((select settings->'pipeline'->'stages'->0->>'name' from workspaces where id = ws), 'To do')
    else 'Ready to Record' end
$$;

-- Stages and types must exist in the workspace's setup.
create or replace function public.check_stage_type() returns trigger
language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  select settings into s from workspaces where id = new.workspace_id;
  if coalesce(s->>'kind', 'video') = 'custom' then
    if tg_table_name = 'projects' and not exists (select 1 from jsonb_array_elements(coalesce(s->'pipeline'->'stages', '[]')) x where x->>'name' = new.stage) then
      raise exception 'There''s no "%" stage in this workspace.', new.stage; end if;
    if jsonb_array_length(coalesce(s->'types', '[]')) > 0 and not exists (select 1 from jsonb_array_elements(s->'types') x where x->>'name' = new.format) then
      raise exception 'There''s no "%" type in this workspace.', new.format; end if;
  else
    if tg_table_name = 'projects' and new.stage not in ('Ready to Record','Awaiting Footage','Ready to Edit','Editing','QC','Revisions','Awaiting Shorts','Ready to Upload','Scheduled','Completed') then
      raise exception 'Unknown stage "%".', new.stage; end if;
    if new.format not in ('Long','Short') then raise exception 'Unknown format "%".', new.format; end if;
  end if;
  return new;
end $$;
drop trigger if exists projects_check_stage_type on public.projects;
create trigger projects_check_stage_type before insert or update of stage, format on public.projects
  for each row execute function public.check_stage_type();
drop trigger if exists ideas_check_type on public.ideas;
create trigger ideas_check_type before insert or update of format on public.ideas
  for each row execute function public.check_stage_type();

-- Completion date follows the workspace's own "finished" columns.
create or replace function public.projects_completed() returns trigger
language plpgsql as $$
begin
  if new.parent_id is null and new.payment_month is null then
    if is_done_stage(new.workspace_id, new.stage) and new.date_completed is null then
      new.date_completed := current_date;
    elsif not is_done_stage(new.workspace_id, new.stage) and tg_op = 'UPDATE' and is_done_stage(old.workspace_id, old.stage) then
      new.date_completed := null;
    end if;
  end if;
  return new;
end $$;

-- Shorts only hold a video back in video workspaces.
create or replace function public.projects_gate_shorts() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null and ws_kind(new.workspace_id) = 'video'
     and new.stage in ('Ready to Upload','Scheduled','Completed')
     and (tg_op = 'INSERT' or old.stage not in ('Ready to Upload','Scheduled','Completed'))
     and coalesce(current_setting('gg.force_complete', true), '') <> 'on'
     and exists (select 1 from projects k where k.parent_id = new.id and not k.archived
                 and k.stage not in ('Ready to Upload','Scheduled','Completed')) then
    new.stage := 'Awaiting Shorts';
    new.date_completed := null;
  end if;
  return new;
end $$;

-- Ideas go to the workspace's first stage.
create or replace function public.send_idea_to_pipeline(p_idea uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare i ideas; pid uuid; ed uuid; st text;
begin
  select * into i from ideas where id = p_idea;
  if i.id is null or not can(i.workspace_id,'projects_edit') or not can_see_channel(i.channel_id) then
    raise exception 'You can''t send this idea to the pipeline.'; end if;
  st := first_stage(i.workspace_id);
  if i.project_id is not null then
    update projects set paused = false, stage = st, title = i.title, brief = i.brief where id = i.project_id;
    pid := i.project_id;
    perform log_activity(i.workspace_id, i.id, pid, 'resumed in pipeline');
  else
    select default_editor into ed from channels where id = i.channel_id;
    insert into projects (workspace_id, channel_id, code, title, format, stage, idea_id, brief, planned_editor, created_by)
      values (i.workspace_id, i.channel_id, next_project_code(i.channel_id), i.title, i.format, st,
              i.id, i.brief, case when ws_kind(i.workspace_id) = 'video' then ed end, auth.uid())
      returning id into pid;
    perform log_activity(i.workspace_id, i.id, pid, 'sent to pipeline');
  end if;
  update ideas set board_column = 'sent', project_id = pid where id = i.id;
  return pid;
end $$;

-- "New item" straight onto the board, without going through ideation.
create or replace function public.create_project(p_channel uuid, p_title text, p_format text, p_stage text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare c channels; pid uuid;
begin
  select * into c from channels where id = p_channel;
  if c.id is null or not can(c.workspace_id, 'projects_edit') or not can_see_channel(c.id) then raise exception 'You can''t add items here.'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'Give it a title.'; end if;
  insert into projects (workspace_id, channel_id, code, title, format, stage, planned_editor, created_by)
  values (c.workspace_id, c.id, next_project_code(c.id), trim(p_title), p_format, coalesce(nullif(p_stage, ''), first_stage(c.workspace_id)),
          case when ws_kind(c.workspace_id) = 'video' then c.default_editor end, auth.uid())
  returning id into pid;
  perform log_activity(c.workspace_id, null, pid, 'created');
  return pid;
end $$;
revoke all on function public.create_project(uuid, text, text, text) from public, anon;
grant execute on function public.create_project(uuid, text, text, text) to authenticated;

-- Scheduling: in custom workspaces any item can have a date, and its stage isn't changed.
create or replace function public.schedule_project(p_project uuid, p_date date, p_time time default null) returns void
language plpgsql security definer set search_path = public as $$
declare p projects; custom boolean;
begin
  select * into p from projects where id = p_project;
  if p.id is null or not (can(p.workspace_id, 'schedule_edit') or can(p.workspace_id, 'projects_edit')) then
    raise exception 'You can''t schedule this.'; end if;
  custom := ws_kind(p.workspace_id) = 'custom';
  if not custom and p.stage not in ('Ready to Upload','Scheduled','Completed') then raise exception 'Only finished videos can be scheduled.'; end if;
  update projects set scheduled_for = p_date, scheduled_time = case when p_date is null then null else p_time end,
    stage = case when custom or p.stage = 'Completed' then p.stage when p_date is null then 'Ready to Upload' else 'Scheduled' end
   where id = p.id;
  perform log_activity(p.workspace_id, null, p.id, case when p_date is null then 'unscheduled' else 'scheduled' end,
    jsonb_build_object('date', p_date));
end $$;

-- Rename or remove a stage/type in a custom workspace, moving its items along.
create or replace function public.rename_in_workspace(p_ws uuid, p_what text, p_from text, p_to text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if ws_role(p_ws) not in ('owner','admin') then raise exception 'Only admins can change the setup.'; end if;
  if p_what = 'stage' then
    update projects set stage = p_to where workspace_id = p_ws and stage = p_from;
  elsif p_what = 'type' then
    update projects set format = p_to where workspace_id = p_ws and format = p_from;
    update ideas set format = p_to where workspace_id = p_ws and format = p_from;
  elsif p_what = 'tag' then
    update projects set tags = case when coalesce(p_to, '') = '' then array_remove(tags, p_from) else array_replace(tags, p_from, p_to) end
     where workspace_id = p_ws and p_from = any(tags);
  else raise exception 'Unknown.'; end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.rename_in_workspace(uuid, text, text, text) from public, anon;
grant execute on function public.rename_in_workspace(uuid, text, text, text) to authenticated;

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
                'code', pr.code, 'title', pr.title, 'task', t.title));
      elsif act->>'type' = 'move_stage' and pr.id is not null and nullif(act->>'stage', '') is not null then
        update projects set stage = act->>'stage' where id = pr.id and stage <> act->>'stage';
      end if;
    end loop;
  end loop;
  perform set_config('gg.auto_depth', depth::text, true);
end $$;
revoke all on function public.run_automations(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;

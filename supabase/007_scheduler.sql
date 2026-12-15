-- GlitchGrid · 007 scheduler: Shorts hold their video back, calendar dates, upload detection, payment month override

-- ---------------------------------------------------------------- new stage: Awaiting Shorts
alter table public.projects drop constraint if exists projects_stage_check;
alter table public.projects add constraint projects_stage_check check (stage in
  ('Ready to Record','Awaiting Footage','Ready to Edit','Editing','QC','Revisions','Awaiting Shorts','Ready to Upload','Scheduled','Completed'));

alter table public.projects
  add column if not exists scheduled_for date,        -- the day it's planned to go live
  add column if not exists scheduled_time time,       -- optional time on that day
  add column if not exists uploaded_on date,          -- the day it actually went live
  add column if not exists upload_match jsonb,        -- a YouTube upload the job thinks is this one, waiting for a yes/no
  add column if not exists pay_month text;            -- 2026-12: pay it in this month instead of the month it completed

create index if not exists projects_sched_idx on public.projects (workspace_id, scheduled_for);

-- A video only reaches the Completed group once all its Shorts have. Until then it waits
-- in "Awaiting Shorts" (In production). "Complete anyway" skips the wait.
create or replace function public.projects_gate_shorts() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null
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
drop trigger if exists projects_a_gate_shorts on public.projects;   -- "a_" so it runs before projects_completed
create trigger projects_a_gate_shorts before insert or update of stage on public.projects
  for each row execute function public.projects_gate_shorts();

-- When a video's last Short is done (or removed), the waiting video moves to Completed (Ready to Upload).
create or replace function public.release_parent(p_parent uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update projects set stage = 'Ready to Upload'
   where id = p_parent and stage = 'Awaiting Shorts'
     and not exists (select 1 from projects k where k.parent_id = p_parent and not k.archived
                     and k.stage not in ('Ready to Upload','Scheduled','Completed'));
end $$;

create or replace function public.projects_release_parent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.parent_id is not null then perform release_parent(old.parent_id); end if;
    return old;
  end if;
  if new.parent_id is not null and (new.stage in ('Ready to Upload','Scheduled','Completed') or new.archived) then
    perform release_parent(new.parent_id);
  end if;
  return new;
end $$;
drop trigger if exists projects_release_parent on public.projects;
create trigger projects_release_parent after update of stage, archived or delete on public.projects
  for each row execute function public.projects_release_parent();

-- "Complete anyway": move a waiting video to Completed even though its Shorts aren't done.
create or replace function public.complete_package(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p projects;
begin
  select * into p from projects where id = p_project;
  if p.id is null or not can(p.workspace_id, 'projects_edit') then raise exception 'You can''t change this project.'; end if;
  perform set_config('gg.force_complete', 'on', true);
  update projects set stage = 'Ready to Upload' where id = p.id;
  perform set_config('gg.force_complete', '', true);
  perform log_activity(p.workspace_id, null, p.id, 'stage', jsonb_build_object('from', p.stage, 'to', 'Ready to Upload', 'forced', true));
end $$;
revoke all on function public.complete_package(uuid) from public, anon;
grant execute on function public.complete_package(uuid) to authenticated;
revoke all on function public.release_parent(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- payments: the package's month, or a chosen one
create or replace function public.finalise_payment(p_ws uuid, p_month text, p_reference text, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  m_start date; pay payments; items jsonb; total numeric; n int;
begin
  if not can(p_ws, 'payments_edit') then raise exception 'You can''t finalise payments here.'; end if;
  if coalesce(trim(p_reference), '') = '' then raise exception 'Add the payment reference.'; end if;
  m_start := to_date(p_month || '-01', 'YYYY-MM-DD');
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'code', p.code, 'title', p.title, 'format', p.format, 'stage', p.stage,
           'shorts', (select count(*) from projects k where k.parent_id = p.id),
           'extra', case when p.format = 'Short' then 0 else greatest(0, (select count(*) from projects k where k.parent_id = p.id) - 1) end,
           'content', case when p.format = 'Short' then 1 else 1 + (select count(*) from projects k where k.parent_id = p.id) end,
           'due', project_amount(p), 'ready', p.ready_in_acc, 'completed', p.date_completed
         ) order by p.date_completed nulls last, p.code), '[]'::jsonb),
         coalesce(sum(project_amount(p)), 0), count(*)
    into items, total, n
    from projects p
   where p.workspace_id = p_ws and p.parent_id is null and p.payment_id is null and p.payment_month is null
     and coalesce(p.pay_month, to_char(p.date_completed, 'YYYY-MM')) = p_month;
  if n = 0 then raise exception 'There are no videos to pay for in this month.'; end if;

  insert into payments (workspace_id, period, month, project_count, invoice_total, invoice_currency, gbp_amount,
                        status, paid_on, reference, notes, sort, details)
  values (p_ws, to_char(m_start, 'Mon-YY'), p_month, n, total, 'GBP', total, 'Completed', current_date,
          trim(p_reference), nullif(trim(coalesce(p_notes, '')), ''),
          coalesce((select max(sort) + 1 from payments where workspace_id = p_ws), 0), items)
  returning * into pay;

  update projects p set payment_id = pay.id, payment_month = p_month, amount_due = (x->>'due')::numeric
    from jsonb_array_elements(items) x where p.id = (x->>'id')::uuid;
  return to_jsonb(pay);
end $$;

-- Videos already waiting on unfinished Shorts move to Awaiting Shorts now.
update public.projects p set stage = 'Awaiting Shorts', date_completed = null
 where p.parent_id is null and p.archived = false and p.payment_month is null
   and p.stage = 'Ready to Upload'
   and exists (select 1 from projects k where k.parent_id = p.id and not k.archived
               and k.stage not in ('Ready to Upload','Scheduled','Completed'));

-- Editors keep seeing their video while it waits for its Shorts.
create or replace function public.can_see_project(p public.projects) returns boolean
language sql stable security definer set search_path = public as $$
  select (can(p.workspace_id, 'projects_view') and can_see_channel(p.channel_id))
      or (p.assigned_editor = auth.uid() and not p.paused
          and p.stage in ('Ready to Edit','Editing','QC','Revisions','Awaiting Shorts','Ready to Upload','Scheduled','Completed'))
$$;

-- ---------------------------------------------------------------- scheduling
-- Put a finished video or Short on a day (or take it off: p_date null).
create or replace function public.schedule_project(p_project uuid, p_date date, p_time time default null) returns void
language plpgsql security definer set search_path = public as $$
declare p projects;
begin
  select * into p from projects where id = p_project;
  if p.id is null or not (can(p.workspace_id, 'schedule_edit') or can(p.workspace_id, 'projects_edit')) then
    raise exception 'You can''t schedule this.'; end if;
  if p.stage not in ('Ready to Upload','Scheduled','Completed') then raise exception 'Only finished videos can be scheduled.'; end if;
  update projects set scheduled_for = p_date, scheduled_time = case when p_date is null then null else p_time end,
    stage = case when p.stage = 'Completed' then 'Completed' when p_date is null then 'Ready to Upload' else 'Scheduled' end
   where id = p.id;
  perform log_activity(p.workspace_id, null, p.id, case when p_date is null then 'unscheduled' else 'scheduled' end,
    jsonb_build_object('date', p_date));
end $$;

-- Mark as live on YouTube (or undo it: p_live null). Also used to accept or dismiss a found upload.
create or replace function public.mark_uploaded(p_project uuid, p_live date, p_url text default null) returns void
language plpgsql security definer set search_path = public as $$
declare p projects;
begin
  select * into p from projects where id = p_project;
  if p.id is null or not (can(p.workspace_id, 'schedule_edit') or can(p.workspace_id, 'projects_edit')) then
    raise exception 'You can''t change this.'; end if;
  if p_live is null then
    update projects set uploaded_on = null,
      stage = case when stage = 'Completed' then (case when scheduled_for is null then 'Ready to Upload' else 'Scheduled' end) else stage end
     where id = p.id;
    perform log_activity(p.workspace_id, null, p.id, 'marked not uploaded', '{}');
  else
    if p.stage not in ('Ready to Upload','Scheduled','Completed') then raise exception 'Only finished videos can be marked as uploaded.'; end if;
    update projects set uploaded_on = p_live, youtube_url = coalesce(nullif(trim(p_url), ''), youtube_url),
      scheduled_for = coalesce(scheduled_for, p_live), stage = 'Completed', upload_match = null
     where id = p.id;
    perform log_activity(p.workspace_id, null, p.id, 'uploaded', jsonb_build_object('date', p_live, 'url', p_url));
  end if;
end $$;

-- "Not this one": forget the suggested upload and don't suggest it again.
create or replace function public.dismiss_upload_match(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p projects;
begin
  select * into p from projects where id = p_project;
  if p.id is null or not (can(p.workspace_id, 'schedule_edit') or can(p.workspace_id, 'projects_edit')) then
    raise exception 'You can''t change this.'; end if;
  update projects set upload_match = jsonb_build_object('rejected',
      coalesce(p.upload_match->'rejected', '[]'::jsonb) || coalesce(to_jsonb(p.upload_match->>'video_id'), '[]'::jsonb))
   where id = p.id;
end $$;

revoke all on function public.schedule_project(uuid, date, time) from public, anon;
revoke all on function public.mark_uploaded(uuid, date, text) from public, anon;
revoke all on function public.dismiss_upload_match(uuid) from public, anon;
grant execute on function public.schedule_project(uuid, date, time) to authenticated;
grant execute on function public.mark_uploaded(uuid, date, text) to authenticated;
grant execute on function public.dismiss_upload_match(uuid) to authenticated;

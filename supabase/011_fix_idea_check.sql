-- GlitchGrid · 011 fix: moving a video back to ideation failed with
-- 'record "new" has no field "stage"'. The stage/type check is shared by projects and ideas, and
-- ideas have no stage, so the stage part now only runs for projects.
create or replace function public.check_stage_type() returns trigger
language plpgsql security definer set search_path = public as $$
declare s jsonb; st text;
begin
  select settings into s from workspaces where id = new.workspace_id;
  if tg_table_name = 'projects' then
    st := to_jsonb(new)->>'stage';
    if coalesce(s->>'kind', 'video') = 'custom' then
      if not exists (select 1 from jsonb_array_elements(coalesce(s->'pipeline'->'stages', '[]')) x where x->>'name' = st) then
        raise exception 'There''s no "%" stage in this workspace.', st; end if;
    elsif st not in ('Ready to Record','Awaiting Footage','Ready to Edit','Editing','QC','Revisions','Awaiting Shorts','Ready to Upload','Scheduled','Completed') then
      raise exception 'Unknown stage "%".', st;
    end if;
  end if;
  if coalesce(s->>'kind', 'video') = 'custom' then
    if jsonb_array_length(coalesce(s->'types', '[]')) > 0 and not exists (select 1 from jsonb_array_elements(s->'types') x where x->>'name' = new.format) then
      raise exception 'There''s no "%" type in this workspace.', new.format; end if;
  elsif new.format not in ('Long','Short') then
    raise exception 'Unknown format "%".', new.format;
  end if;
  return new;
end $$;

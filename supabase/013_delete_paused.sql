-- GlitchGrid · 013 deleting an idea also removes its paused video
--
-- A video moved back to ideation is "paused" and linked to its idea. Deleting that idea used to leave
-- the paused video behind (still listed under Paused). Now the paused video goes with it. A paused
-- video that was ever finished is archived instead, so its history and payments stay findable.

create or replace function public.remove_paused_project(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update projects set archived = true, paused = false, archived_on = current_date
   where id = pid and paused and not archived and date_completed is not null;
  delete from projects where id = pid and paused and not archived and date_completed is null;
end $$;
revoke all on function public.remove_paused_project(uuid) from public, anon, authenticated;

create or replace function public.idea_delete_paused() returns trigger
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  -- runs after the idea is gone (the video's link to it is already cleared), so match on the idea's video
  for pid in select id from projects where (id = old.project_id or idea_id = old.id) and paused and not archived loop
    perform remove_paused_project(pid);
  end loop;
  return null;
end $$;
drop trigger if exists idea_delete_paused on public.ideas;
create trigger idea_delete_paused after delete on public.ideas for each row execute function public.idea_delete_paused();

-- Clean up the ones already left behind: paused videos whose idea no longer exists.
do $$ declare pid uuid; begin
  for pid in select p.id from projects p
              where p.paused and not p.archived
                and not exists (select 1 from ideas i where i.id = p.idea_id or i.project_id = p.id) loop
    perform remove_paused_project(pid);
  end loop;
end $$;

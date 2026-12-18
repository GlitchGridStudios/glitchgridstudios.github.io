-- GlitchGrid · 014 Finoggin: finalise a month early with a cut-off date
--
-- A month can be finalised before it ends with "count uploads up to <date>". Uploads that go live
-- after that date (still in the same calendar month) count in the next month instead. The month an
-- upload belongs to is now worked out here, so the sync, manual uploads and edits all follow it.

alter table public.finoggin_months add column if not exists cutoff date;

create or replace function public.fin_month_for(ws uuid, d date) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from finoggin_months m
                  where m.workspace_id = ws and m.month = to_char(d, 'YYYY-MM') and m.cutoff is not null and d > m.cutoff)
      then to_char(date_trunc('month', d) + interval '1 month', 'YYYY-MM')
    else to_char(d, 'YYYY-MM') end
$$;

create or replace function public.fin_upload_month() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.live_date is not null then new.month := fin_month_for(new.workspace_id, new.live_date); end if;
  return new;
end $$;
drop trigger if exists fin_upload_month on public.finoggin_uploads;
create trigger fin_upload_month before insert or update on public.finoggin_uploads
  for each row execute function public.fin_upload_month();

-- When a month's cut-off is set, changed or cleared, re-sort that month's uploads (and the ones that
-- had rolled into the next month).
create or replace function public.fin_cutoff_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.cutoff is not distinct from old.cutoff then return null; end if;
  update finoggin_uploads set live_date = live_date
   where workspace_id = new.workspace_id and live_date is not null
     and to_char(live_date, 'YYYY-MM') = new.month;
  return null;
end $$;
drop trigger if exists fin_cutoff_changed on public.finoggin_months;
create trigger fin_cutoff_changed after insert or update of cutoff on public.finoggin_months
  for each row execute function public.fin_cutoff_changed();

revoke all on function public.fin_month_for(uuid, date) from public, anon;
grant execute on function public.fin_month_for(uuid, date) to authenticated;

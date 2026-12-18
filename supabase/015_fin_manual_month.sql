-- GlitchGrid · 015 Finoggin: entries added by hand keep their own month
--
-- Videos added by hand (recorded, not uploaded yet) are dated with their planned upload date. A
-- month's early cut-off should not push them into the next month: they were added to be counted in
-- the month their date falls in. Uploads found by the sync still follow the cut-off.

create or replace function public.fin_upload_month() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.live_date is not null then
    new.month := case when new.source = 'Manual' then to_char(new.live_date, 'YYYY-MM')
                      else fin_month_for(new.workspace_id, new.live_date) end;
  end if;
  return new;
end $$;

-- Put back any hand-added entries that a cut-off already moved.
update public.finoggin_uploads set live_date = live_date
 where source = 'Manual' and live_date is not null and month <> to_char(live_date, 'YYYY-MM');

select count(*) filter (where source = 'Manual' and month <> to_char(live_date, 'YYYY-MM')) as manual_moved
  from public.finoggin_uploads;

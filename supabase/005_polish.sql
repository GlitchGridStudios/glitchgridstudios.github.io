-- GlitchGrid · 005 payment finalising (with PDFs), completion dates, Finoggin sync requests

-- ---------------------------------------------------------------- payments
alter table public.payments
  add column if not exists month text,            -- 2026-12 (new-style payments)
  add column if not exists pdf_path text,         -- file in Supabase Storage: <workspace>/payments/<id>.pdf
  add column if not exists drive_file_id text,    -- copy in the payment PDFs Drive folder (made by the background job)
  add column if not exists drive_url text,
  add column if not exists details jsonb;         -- the projects that were paid, as they were at the time

alter table public.projects
  add column if not exists payment_id uuid references public.payments(id) on delete set null,
  add column if not exists ready_in_acc boolean not null default false;

create index if not exists projects_unpaid_idx on public.projects (workspace_id, date_completed) where payment_id is null;

-- A video counts as completed (and so payable) the day it reaches the Completed group:
-- approved in QC, or moved there by hand. Moving it back to editing clears the date.
create or replace function public.projects_completed() returns trigger
language plpgsql as $$
begin
  if new.parent_id is null and new.payment_month is null then
    if new.stage in ('Ready to Upload','Scheduled','Completed') and new.date_completed is null then
      new.date_completed := current_date;
    elsif new.stage not in ('Ready to Upload','Scheduled','Completed') and tg_op = 'UPDATE'
          and old.stage in ('Ready to Upload','Scheduled','Completed') then
      new.date_completed := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists projects_completed on public.projects;
create trigger projects_completed before insert or update of stage on public.projects
  for each row execute function public.projects_completed();

-- What one video is worth to the editor, from the workspace's rates
-- (settings.payments: video_plus_short, extra_short, short_only). A video's price
-- includes its first Short; each further Short is extra. A Short on its own is short_only.
create or replace function public.project_amount(p public.projects) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when p.amount_due is not null then p.amount_due
    when p.format = 'Short' then coalesce((w.settings->'payments'->>'short_only')::numeric, 8)
    else coalesce((w.settings->'payments'->>'video_plus_short')::numeric, 31)
       + greatest(0, (select count(*) from projects k where k.parent_id = p.id) - 1)
         * coalesce((w.settings->'payments'->>'extra_short')::numeric, 8)
  end
  from workspaces w where w.id = p.workspace_id
$$;

-- Finalise one month: records the payment, links its videos to it and returns what the PDF needs.
create or replace function public.finalise_payment(p_ws uuid, p_month text, p_reference text, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  m_start date; m_end date; pay payments; items jsonb; total numeric; n int;
begin
  if not can(p_ws, 'payments_edit') then raise exception 'You can''t finalise payments here.'; end if;
  if coalesce(trim(p_reference), '') = '' then raise exception 'Add the payment reference.'; end if;
  m_start := to_date(p_month || '-01', 'YYYY-MM-DD');
  m_end := (m_start + interval '1 month')::date;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'code', p.code, 'title', p.title, 'format', p.format, 'stage', p.stage,
           'shorts', (select count(*) from projects k where k.parent_id = p.id),
           'extra', case when p.format = 'Short' then 0 else greatest(0, (select count(*) from projects k where k.parent_id = p.id) - 1) end,
           'content', case when p.format = 'Short' then 1 else 1 + (select count(*) from projects k where k.parent_id = p.id) end,
           'due', project_amount(p), 'ready', p.ready_in_acc, 'completed', p.date_completed
         ) order by p.date_completed, p.code), '[]'::jsonb),
         coalesce(sum(project_amount(p)), 0), count(*)
    into items, total, n
    from projects p
   where p.workspace_id = p_ws and p.parent_id is null and p.payment_id is null and p.payment_month is null
     and p.date_completed >= m_start and p.date_completed < m_end;
  if n = 0 then raise exception 'There are no completed videos to pay for in this month.'; end if;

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

-- Deleting a payment puts its videos back in the list to be paid.
create or replace function public.payments_unlink() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update projects set payment_id = null, payment_month = null where payment_id = old.id;
  return old;
end $$;
drop trigger if exists payments_unlink on public.payments;
create trigger payments_unlink before delete on public.payments for each row execute function public.payments_unlink();

revoke all on function public.finalise_payment(uuid, text, text, text) from public, anon;
grant execute on function public.finalise_payment(uuid, text, text, text) to authenticated;
revoke all on function public.project_amount(public.projects) from public, anon;
grant execute on function public.project_amount(public.projects) to authenticated;

-- Completed videos that are already in the Completed group get their date now, so they show up to be paid.
update public.projects set date_completed = coalesce(date_completed, current_date)
 where parent_id is null and payment_month is null and archived = false
   and stage in ('Ready to Upload','Scheduled','Completed') and date_completed is null;

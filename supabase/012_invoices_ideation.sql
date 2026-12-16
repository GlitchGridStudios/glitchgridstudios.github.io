-- GlitchGrid · 012 Finoggin invoices, and no "Ready" column in Ideation
--
-- Invoice details (who it's from, bill to, payment details) and each month's finalised invoice are kept
-- in their own tables that only people who can edit Finoggin can read, because they hold bank details.
-- Invoices aren't stored as files: the PDF is rebuilt from the saved snapshot whenever it's downloaded.

create table if not exists public.finoggin_invoice_info (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  info jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.finoggin_invoices (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  month text not null,                 -- YYYY-MM
  number text not null,                -- e.g. INV-005
  details jsonb not null default '{}', -- the invoice details as they were when finalised
  rows jsonb not null default '[]',    -- [{title, code, kind, date, amount}]
  total numeric not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, month)
);

alter table public.finoggin_invoice_info enable row level security;
alter table public.finoggin_invoices enable row level security;
drop policy if exists fin_invoice_info_all on public.finoggin_invoice_info;
drop policy if exists fin_invoices_all on public.finoggin_invoices;
create policy fin_invoice_info_all on public.finoggin_invoice_info for all
  using (can(workspace_id, 'finoggin_edit')) with check (can(workspace_id, 'finoggin_edit'));
create policy fin_invoices_all on public.finoggin_invoices for all
  using (can(workspace_id, 'finoggin_edit')) with check (can(workspace_id, 'finoggin_edit'));
grant select, insert, update, delete on public.finoggin_invoice_info, public.finoggin_invoices to authenticated;

-- Ideas are sent to the pipeline as soon as they're ready, so the Ready column goes.
-- Anything still sitting in it moves back to Preparation (nothing is lost).
update public.ideas set board_column = 'prep' where board_column = 'ready';

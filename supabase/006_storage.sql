-- GlitchGrid · 006 file storage (images in briefs and comments, payment PDFs)
-- Files live in one private bucket. Each file's path starts with its workspace id,
-- so only people in that workspace (and the app owner) can see it. Payment PDFs
-- (<workspace>/payments/...) are only for people who can see payments.

insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create or replace function public.file_ws(path text) returns uuid
language plpgsql immutable as $$
begin return split_part(path, '/', 1)::uuid; exception when others then return null; end $$;

drop policy if exists gg_files_read on storage.objects;
drop policy if exists gg_files_insert on storage.objects;
drop policy if exists gg_files_update on storage.objects;
drop policy if exists gg_files_delete on storage.objects;

create policy gg_files_read on storage.objects for select to authenticated using (
  bucket_id = 'files' and public.ws_role(public.file_ws(name)) is not null
  and (split_part(name, '/', 2) <> 'payments' or public.can(public.file_ws(name), 'payments_view')));

create policy gg_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'files' and public.ws_role(public.file_ws(name)) is not null
  and (split_part(name, '/', 2) <> 'payments' or public.can(public.file_ws(name), 'payments_edit')));

create policy gg_files_update on storage.objects for update to authenticated using (
  bucket_id = 'files' and (owner = auth.uid() or public.ws_role(public.file_ws(name)) in ('owner','admin')));

create policy gg_files_delete on storage.objects for delete to authenticated using (
  bucket_id = 'files' and (owner = auth.uid() or public.ws_role(public.file_ws(name)) in ('owner','admin')));

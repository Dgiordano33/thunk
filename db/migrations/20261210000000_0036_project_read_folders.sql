alter table public.projects add column approved_read_folders text[] not null default '{}';

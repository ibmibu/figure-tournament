-- Run once in the Supabase SQL Editor before deploying admin-managed homepage announcements.
create table if not exists public.site_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 100),
  body text not null check (char_length(body) between 1 and 2000),
  date date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists site_announcements_date_idx
  on public.site_announcements (date desc, created_at desc);

alter table public.site_announcements enable row level security;
-- No direct client policies. Reads and all mutations go through the server API.

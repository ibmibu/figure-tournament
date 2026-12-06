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

-- Preserve the announcement that was previously hard-coded on the homepage.
insert into public.site_announcements (title, body, date)
select
  'チーム大会の進行方法について',
  'チーム大会は「大会開始 → チェックイン → チーム結成」の順で進行します。チェックイン済みの参加者を対象にチームを結成し、奇数で余った参加者は仮参加として待機します。',
  date '2026-12-07'
where not exists (
  select 1 from public.site_announcements
  where title = 'チーム大会の進行方法について' and date = date '2026-12-07'
);

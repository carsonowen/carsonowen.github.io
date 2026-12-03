-- FlipScore: the shared drops feed.
--
-- Run once in your Supabase project: SQL Editor -> New query -> paste all of
-- this -> Run. Safe to run again (it only adds what's missing).
--
-- Who can do what:
--   * Your machine (the secret key in .env) writes the feed. The secret key
--     bypasses row-level security; it never goes in the browser.
--   * Signed-in members (emails in feed_members) can READ the feed. Nothing else.
--   * Anyone else, signed in or not, sees nothing.

create table if not exists public.feed_drops (
  id          text primary key,             -- the drop's id on the publisher's machine
  updated_at  timestamptz not null default now(),
  detected_at timestamptz,
  payload     jsonb not null                -- { drop, predictions, unscoredReason }
);
create index if not exists feed_drops_updated_at on public.feed_drops (updated_at);

create table if not exists public.feed_members (
  email    text primary key check (email = lower(email)),
  added_at timestamptz not null default now()
);

alter table public.feed_drops   enable row level security;
alter table public.feed_members enable row level security;

drop policy if exists "members read the feed" on public.feed_drops;
create policy "members read the feed" on public.feed_drops
  for select to authenticated
  using (exists (select 1 from public.feed_members m where m.email = lower(auth.jwt() ->> 'email')));

drop policy if exists "members see their own membership" on public.feed_members;
create policy "members see their own membership" on public.feed_members
  for select to authenticated
  using (email = lower(auth.jwt() ->> 'email'));

-- Belt and braces on top of RLS: browsers can only ever read.
revoke all on public.feed_drops   from anon;
revoke all on public.feed_members from anon;
revoke insert, update, delete, truncate on public.feed_drops   from authenticated;
revoke insert, update, delete, truncate on public.feed_members from authenticated;
grant select on public.feed_drops   to authenticated;
grant select on public.feed_members to authenticated;
-- The secret key acts as service_role. Newer projects don't grant it new tables by default.
grant select, insert, update, delete on public.feed_drops   to service_role;
grant select, insert, update, delete on public.feed_members to service_role;

-- Live updates: the web version hears about new drops within seconds.
do $$
begin
  alter publication supabase_realtime add table public.feed_drops;
exception when duplicate_object then null;
end $$;

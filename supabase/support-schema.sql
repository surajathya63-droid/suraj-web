-- Run in Supabase SQL editor. Creates NEW tables only; existing tables untouched.
create table if not exists public.support_chats (
  id uuid primary key default gen_random_uuid(),
  session_id text not null,
  role text not null check (role in ('user','assistant','admin')),
  content text not null,
  created_at timestamptz not null default now()
);
create index if not exists support_chats_session_idx on public.support_chats (session_id, created_at);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  session_id text not null,
  name text,
  email text not null,
  message text,
  status text not null default 'open',
  created_at timestamptz not null default now()
);

-- RLS on: public/anon can NOT read or write. Only the Edge Function (service role) writes.
alter table public.support_chats enable row level security;
alter table public.support_tickets enable row level security;

-- Admin dashboard access: replace the condition with YOUR admin check
-- (e.g. a profiles.role = 'admin' lookup). Do not leave it open to all logged-in users.
-- create policy "admin read chats" on public.support_chats for select to authenticated using (<is_admin_condition>);
-- create policy "admin read tickets" on public.support_tickets for select to authenticated using (<is_admin_condition>);

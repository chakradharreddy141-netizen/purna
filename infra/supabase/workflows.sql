-- Optional Supabase table for cross-device Purna Workflow Recipe synchronization.
-- Run this SQL in your Supabase project when enabling NEXT_PUBLIC_SUPABASE_URL sync.

create table if not exists public.purna_workflow_recipes (
  id text primary key,
  user_id uuid references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  recipe_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.purna_workflow_recipes enable row level security;

create policy "Users manage own workflow recipes"
  on public.purna_workflow_recipes
  for all
  using (auth.uid() = user_id or user_id is null)
  with check (auth.uid() = user_id or user_id is null);

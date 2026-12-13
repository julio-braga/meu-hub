-- Rode isto uma vez no Supabase: SQL Editor → New query → colar → Run
create table if not exists public.items (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  col text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, col, id)
);

alter table public.items enable row level security;

create policy "dono le" on public.items for select to authenticated using ((select auth.uid()) = user_id);
create policy "dono cria" on public.items for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "dono altera" on public.items for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "dono apaga" on public.items for delete to authenticated using ((select auth.uid()) = user_id);

-- Painel admin: rode uma vez no Supabase (SQL Editor → New query → Run)
create table if not exists public.members (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  email text, name text,
  approved boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.members add column if not exists blocked boolean not null default false;
alter table public.members add column if not exists role text not null default 'user';
alter table public.members add column if not exists last_seen timestamptz;
alter table public.members enable row level security;
grant select, insert, update, delete on public.members to authenticated;

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select lower(coalesce(auth.jwt()->>'email','')) = 'julio.cgbraga@hotmail.com'
      or exists(select 1 from public.members where user_id = auth.uid() and role = 'admin' and approved and not blocked)
$$;
create or replace function public.is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.members where user_id = auth.uid() and approved and not blocked)
$$;
create or replace function public.touch_seen() returns void language sql security definer set search_path = public as $$
  update public.members set last_seen = now() where user_id = auth.uid()
$$;
create or replace function public.admin_stats() returns table(user_id uuid, items bigint, last_change timestamptz) language sql stable security definer set search_path = public as $$
  select i.user_id, count(*), max(i.updated_at) from public.items i where public.is_admin() group by i.user_id
$$;
grant execute on function public.touch_seen() to authenticated;
grant execute on function public.admin_stats() to authenticated;

drop policy if exists "ver membros" on public.members;
drop policy if exists "pedir acesso" on public.members;
drop policy if exists "admin aprova" on public.members;
drop policy if exists "admin remove" on public.members;
create policy "ver membros" on public.members for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());
create policy "pedir acesso" on public.members for insert to authenticated with check (user_id = (select auth.uid()) and ((approved = false and blocked = false and role = 'user') or public.is_admin()));
create policy "admin aprova" on public.members for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin remove" on public.members for delete to authenticated using (public.is_admin());

insert into public.members (user_id, email, name, approved, role)
select id, email, 'Júlio', true, 'admin' from auth.users where lower(email) = 'julio.cgbraga@hotmail.com'
on conflict (user_id) do update set approved = true, blocked = false, role = 'admin';

drop policy if exists "dono le" on public.items;
drop policy if exists "dono cria" on public.items;
drop policy if exists "dono altera" on public.items;
drop policy if exists "dono apaga" on public.items;
create policy "dono le" on public.items for select to authenticated using ((select auth.uid()) = user_id and public.is_member());
create policy "dono cria" on public.items for insert to authenticated with check ((select auth.uid()) = user_id and public.is_member());
create policy "dono altera" on public.items for update to authenticated using ((select auth.uid()) = user_id and public.is_member()) with check ((select auth.uid()) = user_id and public.is_member());
create policy "dono apaga" on public.items for delete to authenticated using ((select auth.uid()) = user_id and public.is_member());

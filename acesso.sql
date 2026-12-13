-- Aprovação de acesso: rode uma vez no Supabase (SQL Editor → New query → Run)
create table if not exists public.members (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  email text,
  name text,
  approved boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.members enable row level security;
grant select, insert, update, delete on public.members to authenticated;

create or replace function public.is_admin() returns boolean language sql stable as $$
  select lower(coalesce(auth.jwt()->>'email','')) = 'julio.cgbraga@hotmail.com'
$$;
create or replace function public.is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.members where user_id = auth.uid() and approved)
$$;

create policy "ver membros" on public.members for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());
create policy "pedir acesso" on public.members for insert to authenticated with check (user_id = (select auth.uid()) and (approved = false or public.is_admin()));
create policy "admin aprova" on public.members for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin remove" on public.members for delete to authenticated using (public.is_admin());

insert into public.members (user_id, email, name, approved)
select id, email, 'Júlio', true from auth.users where lower(email) = 'julio.cgbraga@hotmail.com'
on conflict (user_id) do update set approved = true;

-- só quem foi aprovado acessa os próprios dados
drop policy if exists "dono le" on public.items;
drop policy if exists "dono cria" on public.items;
drop policy if exists "dono altera" on public.items;
drop policy if exists "dono apaga" on public.items;
create policy "dono le" on public.items for select to authenticated using ((select auth.uid()) = user_id and public.is_member());
create policy "dono cria" on public.items for insert to authenticated with check ((select auth.uid()) = user_id and public.is_member());
create policy "dono altera" on public.items for update to authenticated using ((select auth.uid()) = user_id and public.is_member()) with check ((select auth.uid()) = user_id and public.is_member());
create policy "dono apaga" on public.items for delete to authenticated using ((select auth.uid()) = user_id and public.is_member());

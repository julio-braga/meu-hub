-- Fila de atendimento: rode uma vez no Supabase (SQL Editor → New query → colar → Run)
-- O cliente só consegue ver a própria senha, a posição e a previsão, através da função fila_status.
-- Nome, telefone e mensagem do cliente NÃO ficam aqui: ficam só nos seus dados privados do hub.

create table if not exists public.fila (
  id uuid primary key,
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  code text not null,
  prio int not null default 0,
  status text not null default 'wait' check (status in ('wait','serving','done','canceled')),
  created_at timestamptz not null default now(),
  called_at timestamptz,
  done_at timestamptz
);
create index if not exists fila_owner_status on public.fila (owner, status);
alter table public.fila enable row level security;
grant select, insert, update, delete on public.fila to authenticated;
drop policy if exists "fila dono" on public.fila;
create policy "fila dono" on public.fila for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

create table if not exists public.fila_cfg (
  owner uuid primary key default auth.uid() references auth.users on delete cascade,
  open boolean not null default false,
  avg_min numeric not null default 8,
  title text not null default 'Atendimento',
  updated_at timestamptz not null default now()
);
alter table public.fila_cfg enable row level security;
grant select, insert, update, delete on public.fila_cfg to authenticated;
drop policy if exists "fila cfg dono" on public.fila_cfg;
create policy "fila cfg dono" on public.fila_cfg for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

-- Página pública de acompanhamento: devolve só os dados daquela senha
create or replace function public.fila_status(t uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'code', f.code,
    'status', f.status,
    'prio', f.prio > 0,
    'pos', case when f.status = 'wait' then 1 + (
      select count(*) from fila x where x.owner = f.owner and x.status = 'wait'
        and (x.prio > f.prio or (x.prio = f.prio and x.created_at < f.created_at))) end,
    'ahead_prio', (select count(*) from fila x where x.owner = f.owner and x.status = 'wait' and x.prio > f.prio),
    'serving', (select x.code from fila x where x.owner = f.owner and x.status = 'serving' order by x.called_at desc limit 1),
    'serving_since', (select x.called_at from fila x where x.owner = f.owner and x.status = 'serving' order by x.called_at desc limit 1),
    'open', coalesce(c.open, false),
    'avg', coalesce(c.avg_min, 8),
    'title', coalesce(c.title, 'Atendimento'),
    'now', now()
  )
  from fila f left join fila_cfg c on c.owner = f.owner
  where f.id = t
$$;
revoke all on function public.fila_status(uuid) from public;
grant execute on function public.fila_status(uuid) to anon, authenticated;

-- Link da sala: mostra a fila inteira (só senhas), sem estar ligado a um cliente
alter table public.fila_cfg add column if not exists room uuid not null default gen_random_uuid();
create unique index if not exists fila_cfg_room on public.fila_cfg (room);

create or replace function public.fila_sala(r uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'title', c.title,
    'open', c.open,
    'avg', c.avg_min,
    'serving', (select x.code from fila x where x.owner = c.owner and x.status = 'serving' order by x.called_at desc limit 1),
    'serving_since', (select x.called_at from fila x where x.owner = c.owner and x.status = 'serving' order by x.called_at desc limit 1),
    'waiting', coalesce((select json_agg(json_build_object('code', w.code, 'prio', w.prio > 0) order by w.prio desc, w.created_at)
                from fila w where w.owner = c.owner and w.status = 'wait'), '[]'::json),
    'now', now()
  )
  from fila_cfg c where c.room = r
$$;
revoke all on function public.fila_sala(uuid) from public;
grant execute on function public.fila_sala(uuid) to anon, authenticated;

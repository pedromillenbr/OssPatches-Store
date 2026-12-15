// Teste de RLS/IDOR em Postgres local (PGlite). Dados 100% fictícios.
// Reproduz o modelo do Supabase: papel `authenticated`, auth.uid()/auth.jwt()
// lidos de request.jwt.claims. A política por e-mail é copiada literalmente
// de supabase/orders_guest_recovery.sql. A política por user_id e a de perfil
// NÃO estão no repositório: aqui são SUPOSIÇÕES (o padrão do Supabase) e estão
// marcadas como tal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const REPO = process.env.REPO;
const guestSql = readFileSync(`${REPO}/supabase/orders_guest_recovery.sql`, 'utf8');

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const EVIL = '00000000-0000-0000-0000-0000000000ee';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    grant usage on schema auth to authenticated;
    grant select on auth.users to authenticated;

    create table public.orders (
      id bigint generated always as identity primary key,
      order_ref text unique, user_id uuid not null, customer_name text, customer_cpf text);
    alter table public.orders enable row level security;
    -- SUPOSIÇÃO: política original por dono (não está no repo).
    create policy orders_select_own on public.orders for select to authenticated using (user_id = auth.uid());
    grant select on public.orders to authenticated;

    create table public.profiles (id uuid primary key, full_name text, is_admin boolean not null default false);
    alter table public.profiles enable row level security;
    -- SUPOSIÇÃO: política "cada um edita o próprio perfil" (padrão do Supabase).
    create policy profiles_select_own on public.profiles for select to authenticated using (id = auth.uid());
    create policy profiles_update_own on public.profiles for update to authenticated using (id = auth.uid());
    grant select, update on public.profiles to authenticated;
  `);
  // Aplica o arquivo real do repositório.
  await db.exec(guestSql);

  await db.query(`insert into auth.users values ($1,'ana@exemplo.test', now()), ($2,'bia.o''neil@exemplo.test', now()), ($3,'bia.o''neil@exemplo.test', null)`, [A, B, EVIL]);
  await db.query(`insert into public.orders (order_ref,user_id,customer_email,customer_name,customer_cpf) values
    ('OSS-260101-AAAAAAAA',$1,'ana@exemplo.test','Ana Teste','111.111.111-11'),
    ('OSS-260101-BBBBBBBB',$2,'bia.o''neil@exemplo.test','Bia Teste','222.222.222-22')`, [A, B]);
  await db.query(`insert into public.profiles (id, full_name) values ($1,'Ana'),($2,'Bia'),($3,'Evil')`, [A, B, EVIL]);
  return db;
}

async function as(db, claims, sql, params = []) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
  await db.exec('set role authenticated');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
}

const FIX_SQL = `
  -- CORREÇÃO PROPOSTA: só vale o e-mail que a pessoa confirmou.
  create or replace function public.current_user_email_confirmed() returns text
    language sql stable security definer set search_path = '' as
    $$ select lower(u.email) from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null $$;
  revoke all on function public.current_user_email_confirmed() from public;
  grant execute on function public.current_user_email_confirmed() to authenticated;
  drop policy if exists "orders_select_by_email" on public.orders;
  create policy "orders_select_by_email" on public.orders for select to authenticated
    using (customer_email is not null and lower(customer_email) = public.current_user_email_confirmed());

  -- CORREÇÃO PROPOSTA: ninguém se promove a admin pela API pública.
  create or replace function public.block_is_admin_change() returns trigger
    language plpgsql set search_path = '' as $$
  begin
    if new.is_admin is distinct from old.is_admin and current_user in ('authenticated','anon') then
      raise exception 'is_admin só pode ser alterado pelo servidor';
    end if;
    return new;
  end $$;
  create trigger profiles_block_is_admin before update on public.profiles
    for each row execute function public.block_is_admin_change();
`;

test('conta A lê o próprio pedido', async () => {
  const db = await setup();
  const rows = await as(db, { sub: A, email: 'ana@exemplo.test' }, 'select order_ref from public.orders');
  assert.deepEqual(rows.map((r) => r.order_ref), ['OSS-260101-AAAAAAAA']);
});

test('conta A NÃO lê, edita nem apaga o pedido de B', async () => {
  const db = await setup();
  const claims = { sub: A, email: 'ana@exemplo.test' };
  assert.equal((await as(db, claims, `select * from public.orders where order_ref='OSS-260101-BBBBBBBB'`)).length, 0);
  // Sem GRANT de update/delete o Postgres recusa com erro de permissão (negado sem vazar dado).
  await assert.rejects(as(db, claims, `update public.orders set customer_name='x' where order_ref='OSS-260101-BBBBBBBB'`), /permission denied/);
  await assert.rejects(as(db, claims, `delete from public.orders where order_ref='OSS-260101-BBBBBBBB'`), /permission denied/);
});

test('apóstrofo no e-mail é dado, não altera o filtro (consulta parametrizada)', async () => {
  const db = await setup();
  const payload = "x' or '1'='1";
  const rows = await as(db, { sub: A, email: 'ana@exemplo.test' }, 'select order_ref from public.orders where customer_email = $1', [payload]);
  assert.equal(rows.length, 0);
  const own = await as(db, { sub: B, email: "bia.o'neil@exemplo.test" }, 'select order_ref from public.orders');
  assert.deepEqual(own.map((r) => r.order_ref), ['OSS-260101-BBBBBBBB']);
});

test('[FALHA ANTES] conta com e-mail NÃO confirmado de B lê pedido (CPF) de B', async () => {
  const db = await setup();
  const rows = await as(db, { sub: EVIL, email: "bia.o'neil@exemplo.test" }, 'select customer_cpf from public.orders');
  // Demonstra a condição: se o projeto emitir sessão antes de confirmar o e-mail, vaza.
  assert.equal(rows.length, 1, 'política atual confia no e-mail do JWT sem exigir confirmação');
});

test('[CORRIGIDO] e-mail não confirmado não lê; dono confirmado continua lendo', async () => {
  const db = await setup();
  await db.exec(FIX_SQL);
  assert.equal((await as(db, { sub: EVIL, email: "bia.o'neil@exemplo.test" }, 'select 1 from public.orders')).length, 0);
  assert.equal((await as(db, { sub: B, email: "bia.o'neil@exemplo.test" }, 'select 1 from public.orders')).length, 1);
});

test('[FALHA ANTES, se a política de perfil for a padrão] usuário comum vira admin', async () => {
  const db = await setup();
  await as(db, { sub: A }, 'update public.profiles set is_admin = true where id = $1', [A]);
  const [row] = (await db.query('select is_admin from public.profiles where id=$1', [A])).rows;
  assert.equal(row.is_admin, true);
});

test('[CORRIGIDO] usuário comum não muda is_admin, mas edita o próprio nome', async () => {
  const db = await setup();
  await db.exec(FIX_SQL);
  await assert.rejects(as(db, { sub: A }, 'update public.profiles set is_admin = true where id = $1', [A]), /is_admin/);
  await as(db, { sub: A }, `update public.profiles set full_name = 'Ana Nova' where id = $1`, [A]);
  const [row] = (await db.query('select full_name, is_admin from public.profiles where id=$1', [A])).rows;
  assert.deepEqual(row, { full_name: 'Ana Nova', is_admin: false });
});

export { FIX_SQL };

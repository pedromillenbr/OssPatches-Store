-- PROPOSTA da auditoria de 27/11/2026. Conferida contra o banco real em 15/12/2026
-- (políticas atuais: perfil já não deixa mexer em is_admin; nenhum pedido some
-- com a regra de e-mail confirmado). RODADA no banco real pelo dono em
-- 15/12/2026 (SQL Editor) e conferida em pg_policies/pg_trigger.
-- =============================================================================
-- Antes de rodar: confira as políticas atuais (consulta no fim do arquivo) e
-- teste num branch do Banco de Dados. Testado localmente em Postgres (PGlite)
-- com tests/security/rls.test.mjs.
--
-- 1) "Meus pedidos" por e-mail só vale para e-mail CONFIRMADO.
--    A política atual (orders_guest_recovery.sql) confia no e-mail do token.
--    Se o projeto emitir sessão antes da confirmação, quem se cadastrar com o
--    e-mail de outra pessoa lê os pedidos dela (nome, CPF, endereço).
create or replace function public.current_user_email_confirmed() returns text
  language sql stable security definer set search_path = '' as
  $$ select lower(u.email) from auth.users u
     where u.id = auth.uid() and u.email_confirmed_at is not null $$;
revoke all on function public.current_user_email_confirmed() from public, anon;
grant execute on function public.current_user_email_confirmed() to authenticated;

drop policy if exists "orders_select_by_email" on public.orders;
create policy "orders_select_by_email"
  on public.orders for select to authenticated
  using (customer_email is not null
         and lower(customer_email) = public.current_user_email_confirmed());

-- 2) Ninguém vira admin pela API pública, seja qual for a política de UPDATE
--    do perfil. Só o servidor (chave de serviço) ou o SQL Editor mudam is_admin.
create or replace function public.block_is_admin_change() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if new.is_admin is distinct from old.is_admin
     and current_user in ('authenticated', 'anon') then
    raise exception 'is_admin só pode ser alterado pelo servidor';
  end if;
  return new;
end $$;
revoke all on function public.block_is_admin_change() from public, anon, authenticated;
drop trigger if exists profiles_block_is_admin on public.profiles;
create trigger profiles_block_is_admin before update on public.profiles
  for each row execute function public.block_is_admin_change();

-- Conferência (somente leitura) — rode e guarde o resultado:
-- select tablename, policyname, cmd, roles, qual, with_check
--   from pg_policies where schemaname in ('public','storage') order by 1, 2;
-- select id, public, file_size_limit, allowed_mime_types from storage.buckets;

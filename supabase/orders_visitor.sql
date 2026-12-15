-- ---------------------------------------------------------------------------
-- Ligar o pedido pago ao visitante que o fez
--
-- O funil comparava coisas de origens diferentes: "Clicou em pagar" vinha dos
-- eventos do navegador, "Pagou" vinha da tabela de pedidos. Pedido importado
-- da planilha, feito na mão ou vindo de navegador com armazenamento bloqueado
-- entrava num lado e não no outro — e em 90 dias "Pagou" (29) ficou maior que
-- "Clicou em pagar" (24), o que é impossível num funil de verdade.
--
-- Guardando o código do visitante junto do pedido, o painel passa a contar a
-- última etapa na mesma régua das outras, e mostra à parte os pedidos que não
-- passaram pelo site.
--
-- Idempotente: rodar duas vezes não faz mal.
-- ---------------------------------------------------------------------------

alter table public.orders add column if not exists visitor_id text;

create index if not exists orders_visitor_idx
  on public.orders (visitor_id)
  where visitor_id is not null;

-- Confira:
-- select count(*) filter (where visitor_id is not null) as com_visitante,
--        count(*) filter (where visitor_id is null)     as sem_visitante
-- from public.orders where status <> 'pending';

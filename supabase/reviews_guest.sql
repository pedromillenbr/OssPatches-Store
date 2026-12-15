-- ---------------------------------------------------------------------------
-- Avaliação de quem comprou sem conta
--
-- A tabela `reviews` já existia, de uma versão em que só cliente logado
-- avaliava: `user_id` era obrigatório. Como quase ninguém cria conta para
-- comprar, nunca entrou uma avaliação — e o painel e a vitrine, que já liam
-- desta tabela, ficaram vazios desde sempre.
--
-- Este arquivo ajusta a tabela existente. É idempotente: rodar duas vezes não
-- faz mal. Rode depois de supabase/reviews.sql.
-- ---------------------------------------------------------------------------

-- 1) Quem avalia pelo link do WhatsApp não tem conta. O vínculo com a compra
--    passa a ser o número do pedido, conferido no servidor antes de gravar.
alter table public.reviews alter column user_id drop not null;

-- 2) Colunas que o fluxo novo usa, caso a tabela antiga não as tenha.
alter table public.reviews add column if not exists order_ref    text;
alter table public.reviews add column if not exists product_slug text;
alter table public.reviews add column if not exists product_name text;
alter table public.reviews add column if not exists author_name  text;
alter table public.reviews add column if not exists comment      text;
alter table public.reviews add column if not exists photos       text[] not null default '{}';
alter table public.reviews add column if not exists status       text   not null default 'pending';
alter table public.reviews add column if not exists created_at   timestamptz not null default now();

-- 3) Uma avaliação por pedido e produto: o link do WhatsApp pode ser clicado
--    várias vezes, e ninguém enche a vitrine com o mesmo pedido.
create unique index if not exists reviews_order_product_idx
  on public.reviews (order_ref, product_slug)
  where order_ref is not null;

-- 4) A vitrine busca por produto e só as aprovadas; o painel lista por data.
create index if not exists reviews_product_approved_idx
  on public.reviews (product_slug, created_at desc)
  where status = 'approved';

-- 5) Público lê só o que foi aprovado; o dono lê tudo e modera. Gravar, só o
--    servidor com a chave de serviço — não existe policy de INSERT.
alter table public.reviews enable row level security;

drop policy if exists reviews_public_read on public.reviews;
create policy reviews_public_read
  on public.reviews for select
  to anon, authenticated
  using (status = 'approved');

drop policy if exists reviews_admin_read on public.reviews;
create policy reviews_admin_read
  on public.reviews for select
  to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_admin = true
  ));

drop policy if exists reviews_admin_update on public.reviews;
create policy reviews_admin_update
  on public.reviews for update
  to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_admin = true
  ))
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_admin = true
  ));

-- 6) Confira o resultado — todas as linhas devem aparecer, e user_id com
--    is_nullable = YES:
--
-- select column_name, data_type, is_nullable
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'reviews'
-- order by ordinal_position;

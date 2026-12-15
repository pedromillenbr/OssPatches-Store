-- Avaliações de clientes, com foto.
--
-- O cliente avalia pelo link que recebe no WhatsApp depois da entrega
-- (/avaliar?pedido=OSS-...). Quem grava é o servidor, com a chave de serviço,
-- depois de conferir que aquele número de pedido existe de verdade — por isso
-- não existe policy de INSERT para o público: ninguém escreve direto no banco.
--
-- O que o site mostra é só o que o dono aprovou.
--
-- ATENÇÃO: se a tabela `reviews` já existe de uma versão anterior, o
-- `create table if not exists` abaixo NÃO a altera — roda sem erro e sem
-- efeito. Depois deste arquivo, rode supabase/reviews_guest.sql, que ajusta
-- a tabela existente (entre outras coisas, torna user_id opcional, sem o que
-- quem compra sem conta nunca consegue avaliar).

create table if not exists public.reviews (
  id           uuid primary key default gen_random_uuid(),
  order_ref    text        not null,
  product_slug text        not null,
  product_name text,
  author_name  text,
  rating       smallint    not null check (rating between 1 and 5),
  comment      text,
  photos       text[]      not null default '{}',
  status       text        not null default 'pending'
                 check (status in ('pending', 'approved', 'rejected')),
  created_at   timestamptz not null default now()
);

-- A vitrine busca por produto e só as aprovadas; o painel lista por data.
create index if not exists reviews_product_approved_idx
  on public.reviews (product_slug, created_at desc)
  where status = 'approved';

create index if not exists reviews_created_idx
  on public.reviews (created_at desc);

-- Uma avaliação por pedido e produto: o link do WhatsApp pode ser clicado
-- várias vezes, e ninguém enche a vitrine com o mesmo pedido.
create unique index if not exists reviews_order_product_idx
  on public.reviews (order_ref, product_slug);

alter table public.reviews enable row level security;

-- Público: só lê o que foi aprovado.
drop policy if exists reviews_public_read on public.reviews;
create policy reviews_public_read
  on public.reviews for select
  to anon, authenticated
  using (status = 'approved');

-- Dono da loja: lê tudo e modera.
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

-- Fotos das avaliações. Público de propósito, ao contrário do bucket das artes:
-- a foto existe para aparecer na página do produto. O envio continua sendo por
-- link assinado pelo servidor, então ninguém despeja arquivo no bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'review-photos',
  'review-photos',
  true,
  8388608,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

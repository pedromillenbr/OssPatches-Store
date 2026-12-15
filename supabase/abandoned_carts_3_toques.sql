-- ---------------------------------------------------------------------------
-- Carrinho abandonado: três lembretes em vez de um, e telefone para o WhatsApp
--
-- Antes: um único lembrete por carrinho, por e-mail, disparado uma vez ao dia
-- às 9h41. Quem abandonava às 23h49 recebia dez horas depois, com a intenção
-- de compra já fria. Agora a varredura roda de hora em hora e manda em três
-- momentos: 1h, 24h e 72h.
--
-- O telefone já é informado no primeiro passo do checkout, mas não era
-- guardado junto do carrinho — então não dava para chamar no WhatsApp quem
-- parou no meio. Passa a ser guardado.
--
-- Idempotente: rodar duas vezes não faz mal.
-- ---------------------------------------------------------------------------

-- Telefone de quem abandonou, como veio do checkout.
alter table public.abandoned_carts add column if not exists phone text;

-- Quantos lembretes já saíram (0, 1, 2 ou 3) e quando saiu o último.
alter table public.abandoned_carts
  add column if not exists reminders_sent integer not null default 0;
alter table public.abandoned_carts
  add column if not exists last_reminder_at timestamptz;

-- Carrinhos que já receberam o lembrete antigo entram na contagem como 1,
-- para ninguém receber de novo o mesmo primeiro toque.
update public.abandoned_carts
   set reminders_sent = 1,
       last_reminder_at = emailed_at
 where emailed_at is not null
   and reminders_sent = 0;

-- A varredura procura por "quem ainda não recebeu o toque N": esta é a
-- consulta que ela faz de hora em hora.
create index if not exists abandoned_carts_lembrete_idx
  on public.abandoned_carts (reminders_sent, created_at)
  where recovered_at is null and unsubscribed = false;

-- Confira:
-- select email, phone, reminders_sent, last_reminder_at, recovered_at
-- from public.abandoned_carts order by created_at desc limit 20;

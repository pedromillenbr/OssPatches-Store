import crypto from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import type { CartItem } from '@/types';

/**
 * Carrinhos abandonados — tudo que fala com a tabela mora aqui.
 *
 * SÓ PODE SER USADO NO SERVIDOR: usa a chave de serviço. A tabela não tem
 * policy de RLS nenhuma de propósito (ver supabase/abandoned_carts.sql), então
 * nenhuma dessas operações funciona a partir do navegador.
 *
 * Nada aqui lança erro para cima: perder o registro de um carrinho nunca pode
 * atrapalhar quem está tentando comprar.
 */

export interface AbandonedCartRow {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  items: CartItem[];
  subtotal: number;
  currency: string;
  token: string;
  created_at: string;
  reminders_sent: number;
}

/**
 * Três toques, em vez de um.
 *
 * Antes era um lembrete só, numa varredura diária: quem abandonava às 23h49
 * recebia às 9h41 do dia seguinte, com a intenção já fria. Agora a varredura
 * roda de hora em hora e manda em três momentos — o primeiro ainda no calor
 * da decisão, o último como última chamada.
 *
 * Depois de REMINDER_GIVE_UP_HOURS paramos: carrinho de uma semana atrás não
 * é mais lembrete, é spam.
 */
export const REMINDER_SCHEDULE_HOURS = [1, 24, 72] as const;
export const REMINDER_GIVE_UP_HOURS = 168; // 7 dias

/** Compatibilidade com quem ainda importa os nomes antigos. */
export const REMINDER_MIN_AGE_HOURS = REMINDER_SCHEDULE_HOURS[0];
export const REMINDER_MAX_AGE_HOURS = REMINDER_GIVE_UP_HOURS;

function newToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

/**
 * Registra (ou atualiza) o carrinho aberto de um e-mail.
 *
 * Um carrinho por e-mail: quem volta e tenta de novo atualiza o mesmo
 * registro, em vez de gerar um segundo lembrete. Ao atualizar, zeramos
 * `emailed_at` e `recovered_at` — é um carrinho novo, merece um lembrete novo.
 * O token é preservado para não invalidar um link já enviado.
 */
export async function saveAbandonedCart(input: {
  email: string;
  name?: string;
  phone?: string;
  items: CartItem[];
  subtotal: number;
  currency: string;
  visitorId?: string;
}): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) return;

  try {
    const email = input.email.trim().toLowerCase();

    const { data: existing } = await admin
      .from('abandoned_carts')
      .select('token, unsubscribed')
      .eq('email', email)
      .maybeSingle();

    const row = {
        email,
        name: input.name?.trim() || null,
        phone: input.phone?.trim() || null,
        items: input.items,
        subtotal: input.subtotal,
        currency: input.currency,
        token: existing?.token ?? newToken(),
        emailed_at: null,
        // Carrinho novo, série de lembretes nova.
        reminders_sent: 0,
        last_reminder_at: null,
        recovered_at: null,
        // Quem pediu para não receber continua sem receber, mesmo voltando.
        unsubscribed: existing?.unsubscribed ?? false,
    };

    let { error } = await admin
      .from('abandoned_carts')
      .upsert({ ...row, visitor_id: input.visitorId ?? null }, { onConflict: 'email' });

    // Banco ainda sem as colunas novas (checkout_events.sql ou
    // abandoned_carts_3_toques.sql não rodados): salva sem elas — guardar o
    // carrinho importa mais que guardar o telefone ou o "parou em".
    if (error && /visitor_id|phone|reminders_sent|last_reminder_at/.test(error.message)) {
      const { phone: _p, reminders_sent: _r, last_reminder_at: _l, ...basico } = row;
      ({ error } = await admin.from('abandoned_carts').upsert(basico, { onConflict: 'email' }));
    }

    if (error) console.error('[abandonedCart] save:', error.message);
  } catch (err) {
    console.error('[abandonedCart] save (inesperado):', err);
  }
}

/**
 * Fecha o carrinho de quem comprou. Chamado na criação do pedido, nas três
 * formas de pagamento — sem isto, a pessoa compraria e receberia um lembrete
 * dizendo que esqueceu o carrinho.
 */
export async function markCartRecovered(email?: string): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin || !email) return;

  try {
    const { error } = await admin
      .from('abandoned_carts')
      .update({ recovered_at: new Date().toISOString() })
      .eq('email', email.trim().toLowerCase())
      .is('recovered_at', null);

    if (error) console.error('[abandonedCart] recovered:', error.message);
  } catch (err) {
    console.error('[abandonedCart] recovered (inesperado):', err);
  }
}

/**
 * Carrinhos que já passaram da hora do próximo toque.
 *
 * Um carrinho com `reminders_sent = 1` só entra de novo quando completa 24h;
 * com 2, quando completa 72h. Assim a varredura pode rodar de hora em hora
 * sem repetir ninguém.
 */
export async function listCartsToRemind(limit = 50): Promise<AbandonedCartRow[]> {
  const admin = getSupabaseAdmin();
  if (!admin) return [];

  const now = Date.now();
  const oldestAllowed = new Date(now - REMINDER_GIVE_UP_HOURS * 3600_000).toISOString();

  let { data, error } = await admin
    .from('abandoned_carts')
    .select('id, email, name, phone, items, subtotal, currency, token, created_at, reminders_sent')
    .is('recovered_at', null)
    .eq('unsubscribed', false)
    .lt('reminders_sent', REMINDER_SCHEDULE_HOURS.length)
    .gte('created_at', oldestAllowed)
    .order('created_at', { ascending: true })
    .limit(limit * 4);

  // Banco ainda sem as colunas dos três toques
  // (supabase/abandoned_carts_3_toques.sql não rodado): volta ao lembrete
  // único de antes. Melhor um lembrete do que nenhum enquanto a migração não
  // roda.
  if (error && /phone|reminders_sent/.test(error.message)) {
    const antigo = await admin
      .from('abandoned_carts')
      .select('id, email, name, items, subtotal, currency, token, created_at')
      .is('emailed_at', null)
      .is('recovered_at', null)
      .eq('unsubscribed', false)
      .gte('created_at', oldestAllowed)
      .order('created_at', { ascending: true })
      .limit(limit * 4);

    error = antigo.error;
    data = (antigo.data ?? []).map((c) => ({
      ...c,
      phone: null,
      reminders_sent: 0,
    })) as typeof data;
  }

  if (error) {
    console.error('[abandonedCart] list:', error.message);
    return [];
  }

  // O corte por horas é feito aqui e não na consulta porque cada carrinho tem
  // o seu próprio prazo, que depende de quantos lembretes já recebeu.
  const devidos = ((data as AbandonedCartRow[]) ?? []).filter((cart) => {
    const enviados = Number(cart.reminders_sent) || 0;
    const prazoHoras = REMINDER_SCHEDULE_HOURS[enviados];
    if (prazoHoras === undefined) return false;
    const idadeHoras = (now - new Date(cart.created_at).getTime()) / 3600_000;
    return idadeHoras >= prazoHoras;
  });

  return devidos.slice(0, limit);
}

/**
 * Marca o lembrete como enviado.
 *
 * Gravamos ANTES de mandar o e-mail: se o envio falhar, a pessoa fica sem
 * lembrete — o que é bem melhor do que o cron tentar de novo amanhã e ela
 * receber o mesmo e-mail várias vezes.
 */
export async function markCartEmailed(id: string, remindersSent: number): Promise<boolean> {
  const admin = getSupabaseAdmin();
  if (!admin) return false;

  const agora = new Date().toISOString();

  // A condição `eq('reminders_sent', remindersSent)` é o que impede duas
  // execuções simultâneas de mandarem o mesmo toque duas vezes: a segunda não
  // encontra mais a linha no estado que esperava.
  let { data, error } = await admin
    .from('abandoned_carts')
    .update({
      reminders_sent: remindersSent + 1,
      last_reminder_at: agora,
      emailed_at: agora,
    })
    .eq('id', id)
    .eq('reminders_sent', remindersSent)
    .select('id');

  // Sem as colunas novas: marca como o código antigo marcava, e o carrinho
  // recebe um lembrete só.
  if (error && /reminders_sent|last_reminder_at/.test(error.message)) {
    const antigo = await admin
      .from('abandoned_carts')
      .update({ emailed_at: agora })
      .eq('id', id)
      .is('emailed_at', null)
      .select('id');
    error = antigo.error;
    data = antigo.data;
  }

  if (error) {
    console.error('[abandonedCart] emailed:', error.message);
    return false;
  }
  return Boolean(data?.length);
}

/** Carrinho pelo token do link do e-mail. */
export async function getCartByToken(token: string): Promise<AbandonedCartRow | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const { data, error } = await admin
    .from('abandoned_carts')
    .select('id, email, name, phone, items, subtotal, currency, token, created_at, reminders_sent')
    .eq('token', token)
    .maybeSingle();

  if (error) {
    console.error('[abandonedCart] byToken:', error.message);
    return null;
  }
  return (data as AbandonedCartRow) ?? null;
}

/** Pedido de "não quero mais receber". */
export async function unsubscribeCart(token: string): Promise<boolean> {
  const admin = getSupabaseAdmin();
  if (!admin) return false;

  const { data, error } = await admin
    .from('abandoned_carts')
    .update({ unsubscribed: true })
    .eq('token', token)
    .select('id');

  if (error) {
    console.error('[abandonedCart] unsubscribe:', error.message);
    return false;
  }
  return Boolean(data?.length);
}

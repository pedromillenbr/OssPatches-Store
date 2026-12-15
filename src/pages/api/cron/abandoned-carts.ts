import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';
import {
  listCartsToRemind,
  markCartEmailed,
  REMINDER_SCHEDULE_HOURS,
} from '@/lib/abandonedCart';
import { sendAbandonedCartEmail } from '@/services/email';

/**
 * Varredura dos carrinhos abandonados — roda pelo Vercel Cron (ver vercel.json).
 *
 * Roda de hora em hora (ver vercel.json) e manda até três lembretes por
 * carrinho: 1h, 24h e 72h depois do abandono. Cedo demais é atropelar quem
 * ainda está comprando; um só, tarde, é perder a intenção.
 *
 * Quem comprou, quem se descadastrou e quem já passou de uma semana não
 * recebe nada.
 *
 * A rota é pública na internet, então exige o CRON_SECRET. Sem ele configurado
 * a rota se recusa a rodar em produção — melhor não mandar e-mail nenhum do
 * que deixar qualquer pessoa disparar a fila inteira.
 */

/** Comparação em tempo constante, para o segredo não vazar pelo tempo de resposta. */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const secret = process.env.CRON_SECRET;

  if (!secret) {
    console.error('[cron] CRON_SECRET ausente — varredura recusada');
    return res.status(500).json({ error: 'Cron not configured' });
  }

  const header = req.headers.authorization ?? '';
  const provided = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!provided || !secretMatches(provided, secret)) {
    console.warn('[cron] chamada sem autorização válida');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const carts = await listCartsToRemind();
  let sent = 0;
  let failed = 0;

  for (const cart of carts) {
    const enviados = Number(cart.reminders_sent) || 0;

    // Marcamos ANTES de enviar. Se o envio falhar, a pessoa fica sem aquele
    // toque — bem melhor do que a varredura da hora seguinte mandar o mesmo
    // e-mail de novo. O update exige que reminders_sent ainda esteja no valor
    // que lemos, então duas execuções simultâneas nunca repetem um toque.
    const claimed = await markCartEmailed(cart.id, enviados);
    if (!claimed) continue;

    try {
      await sendAbandonedCartEmail({
        email: cart.email,
        firstName: (cart.name ?? '').split(' ')[0] || null,
        items: cart.items,
        subtotal: Number(cart.subtotal),
        currency: cart.currency,
        token: cart.token,
        touch: (enviados + 1) as 1 | 2 | 3,
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      console.error(`[cron] falha ao enviar lembrete de ${cart.id}:`, err);
    }
  }

  console.log(
    `[cron] carrinhos abandonados: ${carts.length} devidos ` +
      `(toques em ${REMINDER_SCHEDULE_HOURS.join('h, ')}h), ${sent} enviados, ${failed} falharam`
  );

  return res.status(200).json({ found: carts.length, sent, failed });
}

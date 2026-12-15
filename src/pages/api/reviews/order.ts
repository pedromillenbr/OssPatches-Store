import type { NextApiRequest, NextApiResponse } from 'next';
import { ORDER_ID_REGEX } from '@/lib/checkoutGuards';
import { getPaidOrderForReview } from '@/lib/reviewOrder';
import { rejectIfRateLimited } from '@/lib/rateLimit';
import { handleCors } from '@/lib/cors';

/**
 * O que a página /avaliar precisa saber sobre o pedido: o primeiro nome de
 * quem comprou (para cumprimentar) e quais produtos vieram nele (para a pessoa
 * escolher o que vai avaliar).
 *
 * O número do pedido faz as vezes de senha — tem 8 dígitos hexadecimais
 * sorteados no fim, e só quem comprou recebe o link. Mesmo assim devolvemos o
 * mínimo: primeiro nome e produtos. Nada de sobrenome, e-mail, telefone,
 * endereço ou valor. Pedido inexistente e pedido não pago respondem igual,
 * para a rota não servir de sonda.
 */

interface OrderResponse {
  found: boolean;
  firstName?: string;
  products?: { slug: string; name: string }[];
}

const NOT_FOUND: OrderResponse = { found: false };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<OrderResponse | { error: string }>
) {
  if (handleCors(req, res)) return;

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (await rejectIfRateLimited('review-order', req, res)) return;

  const ref = typeof req.query.pedido === 'string' ? req.query.pedido.trim().toUpperCase() : '';
  if (!ORDER_ID_REGEX.test(ref)) {
    return res.status(400).json({ error: 'Número de pedido inválido.' });
  }

  try {
    const order = await getPaidOrderForReview(ref);
    if (!order) return res.status(200).json(NOT_FOUND);

    return res.status(200).json({
      found: true,
      firstName: order.firstName || undefined,
      products: order.products,
    });
  } catch (err) {
    console.error('[reviews] order:', err);
    return res.status(500).json({ error: 'Não foi possível carregar agora. Tente em instantes.' });
  }
}

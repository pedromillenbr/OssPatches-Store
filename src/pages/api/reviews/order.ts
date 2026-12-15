import type { NextApiRequest, NextApiResponse } from 'next';
import { getOrderFromSheet } from '@/services/googleSheets';
import { ORDER_ID_REGEX } from '@/lib/checkoutGuards';
import { rejectIfRateLimited } from '@/lib/rateLimit';
import { handleCors } from '@/lib/cors';

/**
 * O que a página /avaliar precisa saber sobre o pedido: o primeiro nome de
 * quem comprou (para cumprimentar e já preencher a assinatura) e quais
 * produtos vieram nele (para a pessoa escolher o que vai avaliar).
 *
 * O número do pedido faz as vezes de senha — tem 8 dígitos hexadecimais
 * sorteados no fim, e só quem comprou recebe o link. Mesmo assim devolvemos o
 * mínimo: primeiro nome e produtos. Nada de sobrenome, e-mail, telefone,
 * endereço ou valor. Pedido que não existe responde igual a pedido não pago,
 * para a rota não servir de sonda.
 */

interface OrderResponse {
  found: boolean;
  firstName?: string;
  products?: { slug: string; name: string }[];
}

const NOT_FOUND: OrderResponse = { found: false };

/** Só faz sentido avaliar o que já foi pago. */
const PAID = new Set(['confirmed', 'processing', 'shipped', 'delivered']);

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
    const order = await getOrderFromSheet(ref);
    if (!order || !PAID.has(order.status ?? '')) {
      return res.status(200).json(NOT_FOUND);
    }

    // Um pedido pode ter o mesmo produto duas vezes (tamanhos diferentes);
    // para avaliar, o que importa é o produto, uma vez só.
    const seen = new Set<string>();
    const products: { slug: string; name: string }[] = [];
    for (const item of order.items ?? []) {
      const slug = String(item?.slug ?? '').trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      products.push({ slug, name: String(item?.name ?? slug) });
    }

    if (products.length === 0) return res.status(200).json(NOT_FOUND);

    const fullName = String(order.customer?.name ?? '').trim();
    const firstName = fullName ? fullName.split(/\s+/)[0] : undefined;

    return res.status(200).json({ found: true, firstName, products });
  } catch (err) {
    console.error('[reviews] order:', err);
    return res.status(500).json({ error: 'Não foi possível carregar agora. Tente em instantes.' });
  }
}

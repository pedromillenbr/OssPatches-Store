import type { NextApiRequest, NextApiResponse } from 'next';
import { getOrderFromSheet } from '@/services/googleSheets';
import { ORDER_ID_REGEX } from '@/lib/checkoutGuards';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { rejectIfRateLimited } from '@/lib/rateLimit';
import { isBodyTooLarge } from '@/lib/sanitize';
import { handleCors } from '@/lib/cors';
import {
  isReviewPhotoPath,
  reviewPhotoPublicUrl,
  REVIEW_PHOTO_MAX_COUNT,
} from '@/lib/reviewPhotos';

/**
 * Recebe a avaliação do cliente.
 *
 * Quem grava é esta rota, com a chave de serviço — a tabela não tem policy de
 * INSERT para o público (ver supabase/reviews.sql). Antes de gravar, conferimos
 * que o pedido existe, que está pago e que o produto avaliado estava mesmo nele.
 * É isso que sustenta o selo "Compra verificada" na vitrine.
 *
 * Nasce como 'pending': só aparece no site depois que o dono aprova.
 */

const PAID = new Set(['confirmed', 'processing', 'shipped', 'delivered']);
const COMMENT_MAX = 1000;

/** Texto do cliente: tiramos caracteres de controle e espaços das pontas. */
function cleanComment(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  return text ? text.slice(0, COMMENT_MAX) : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (handleCors(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (await rejectIfRateLimited('review-submit', req, res)) return;

  if (isBodyTooLarge(req, 8 * 1024)) {
    return res.status(413).json({ error: 'Requisição muito grande' });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;

  const ref = typeof body.orderRef === 'string' ? body.orderRef.trim().toUpperCase() : '';
  if (!ORDER_ID_REGEX.test(ref)) {
    return res.status(400).json({ error: 'Número de pedido inválido.' });
  }

  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Escolha de 1 a 5 estrelas.' });
  }

  const productSlug = typeof body.productSlug === 'string' ? body.productSlug.trim() : '';
  if (!productSlug) {
    return res.status(400).json({ error: 'Escolha qual produto você está avaliando.' });
  }

  const comment = cleanComment(body.comment);

  // Só caminhos que o nosso /api/reviews/photo-url gerou.
  const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
  if (rawPhotos.length > REVIEW_PHOTO_MAX_COUNT) {
    return res.status(400).json({ error: `Máximo de ${REVIEW_PHOTO_MAX_COUNT} fotos.` });
  }
  const photoPaths = rawPhotos.filter(isReviewPhotoPath);
  if (photoPaths.length !== rawPhotos.length) {
    return res.status(400).json({ error: 'Foto inválida. Envie novamente.' });
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return res.status(503).json({ error: 'Avaliações indisponíveis no momento.' });
  }

  try {
    const order = await getOrderFromSheet(ref);
    if (!order || !PAID.has(order.status ?? '')) {
      return res.status(404).json({ error: 'Pedido não encontrado.' });
    }

    // O produto avaliado tem de estar no pedido: sem isso, qualquer pessoa com
    // um número de pedido válido avaliaria o catálogo inteiro.
    const inOrder = (order.items ?? []).find((i) => String(i?.slug ?? '') === productSlug);
    if (!inOrder) {
      return res.status(400).json({ error: 'Esse produto não está neste pedido.' });
    }

    // O nome vem do pedido, não do formulário: assim ninguém assina como outra
    // pessoa, e quem avalia não precisa digitar o nome de novo.
    const fullName = String(order.customer?.name ?? '').trim();
    const parts = fullName.split(/\s+/).filter(Boolean);
    const authorName = parts.length > 1
      ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
      : parts[0] || 'Cliente';

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    const photos = photoPaths.map((p) => reviewPhotoPublicUrl(supabaseUrl, p));

    const { error } = await admin.from('reviews').upsert(
      {
        order_ref: ref,
        product_slug: productSlug,
        product_name: String(inOrder.name ?? productSlug),
        author_name: authorName,
        rating,
        comment,
        photos,
        status: 'pending',
      },
      { onConflict: 'order_ref,product_slug' }
    );

    if (error) {
      console.error('[reviews] insert:', error.message);
      return res.status(500).json({ error: 'Não foi possível enviar sua avaliação agora.' });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[reviews] submit:', err);
    return res.status(500).json({ error: 'Não foi possível enviar sua avaliação agora.' });
  }
}

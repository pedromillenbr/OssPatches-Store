import type { NextApiRequest, NextApiResponse } from 'next';
import { ORDER_ID_REGEX } from '@/lib/checkoutGuards';
import { getPaidOrderForReview } from '@/lib/reviewOrder';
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
    const order = await getPaidOrderForReview(ref);
    if (!order) {
      return res.status(404).json({ error: 'Pedido não encontrado.' });
    }

    // O produto avaliado tem de estar no pedido: sem isso, qualquer pessoa com
    // um número de pedido válido avaliaria o catálogo inteiro.
    const inOrder = order.products.find((p) => p.slug === productSlug);
    if (!inOrder) {
      return res.status(400).json({ error: 'Esse produto não está neste pedido.' });
    }

    // O nome vem do pedido, não do formulário: assim ninguém assina como outra
    // pessoa, e quem avalia não precisa digitar o nome de novo.
    const authorName = order.authorName;

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    const photos = photoPaths.map((p) => reviewPhotoPublicUrl(supabaseUrl, p));

    const row = {
      order_ref: ref,
      product_slug: productSlug,
      product_name: inOrder.name,
      author_name: authorName,
      rating,
      comment,
      photos,
      status: 'pending',
    };

    // Procuramos antes de gravar em vez de usar upsert com onConflict: o
    // onConflict precisa de uma restrição única que o PostgREST reconheça, e
    // um índice único nem sempre serve. Aqui funciona de qualquer jeito, e o
    // link do WhatsApp pode ser clicado quantas vezes for.
    const { data: existing, error: findError } = await admin
      .from('reviews')
      .select('id')
      .eq('order_ref', ref)
      .eq('product_slug', productSlug)
      .maybeSingle();

    if (findError) {
      console.error('[reviews] busca:', findError.message);
      return res.status(500).json({ error: 'Não foi possível enviar sua avaliação agora.' });
    }

    const { error } = existing
      ? await admin.from('reviews').update(row).eq('id', (existing as { id: string }).id)
      : await admin.from('reviews').insert(row);

    if (error) {
      console.error('[reviews] gravação:', error.message);
      return res
        .status(500)
        .json({ error: 'Não foi possível enviar sua avaliação agora.', detalhe: error.message });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[reviews] submit:', err);
    return res.status(500).json({ error: 'Não foi possível enviar sua avaliação agora.' });
  }
}

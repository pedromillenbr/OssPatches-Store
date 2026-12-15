import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';
import { rejectIfRateLimited } from '@/lib/rateLimit';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { handleCors } from '@/lib/cors';
import {
  REVIEW_PHOTO_BUCKET,
  REVIEW_PHOTO_EXT_BY_TYPE,
  REVIEW_PHOTO_MAX_BYTES,
} from '@/lib/reviewPhotos';

/**
 * Link de envio de uso único para a foto da avaliação.
 *
 * Quem avalia não tem conta, então o envio não passa por login: o servidor
 * escolhe o nome do arquivo e assina o link. O bucket aceita só JPEG, PNG e
 * WebP de até 8 MB — a regra vale no próprio Banco de Dados, não só aqui.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (handleCors(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (await rejectIfRateLimited('review-photo', req, res)) return;

  const { contentType, size } = (req.body ?? {}) as { contentType?: unknown; size?: unknown };

  const ext = typeof contentType === 'string' ? REVIEW_PHOTO_EXT_BY_TYPE[contentType] : undefined;
  if (!ext) {
    return res.status(400).json({ error: 'Mande a foto em JPG, PNG ou WebP.' });
  }
  if (typeof size !== 'number' || size <= 0 || size > REVIEW_PHOTO_MAX_BYTES) {
    return res.status(400).json({ error: 'A foto precisa ter até 8 MB.' });
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return res.status(503).json({ error: 'Envio de foto indisponível no momento.' });
  }

  const month = new Date().toISOString().slice(0, 7);
  const path = `${month}/${crypto.randomUUID()}.${ext}`;

  const { data, error } = await admin.storage
    .from(REVIEW_PHOTO_BUCKET)
    .createSignedUploadUrl(path);

  if (error || !data) {
    console.error('[reviews] photo-url:', error?.message);
    return res.status(500).json({ error: 'Não foi possível enviar a foto. Tente novamente.' });
  }

  return res.status(200).json({ path, token: data.token });
}

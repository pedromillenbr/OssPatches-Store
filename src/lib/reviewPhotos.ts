/**
 * Fotos que o cliente manda junto com a avaliação, no bucket público
 * `review-photos` (ver supabase/reviews.sql).
 *
 * Mesmo esquema da arte dos patches: o servidor escolhe o nome do arquivo e
 * assina o link de envio, então quem avalia não precisa ter conta e ninguém
 * escolhe onde grava. A diferença é que este bucket é público — a foto existe
 * para aparecer na página do produto.
 */
export const REVIEW_PHOTO_BUCKET = 'review-photos';
export const REVIEW_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const REVIEW_PHOTO_MAX_COUNT = 3;

export const REVIEW_PHOTO_EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const PATH_RE =
  /^\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/** Só aceitamos caminhos que o nosso próprio servidor gerou. */
export function isReviewPhotoPath(value: unknown): value is string {
  return typeof value === 'string' && PATH_RE.test(value);
}

/** Endereço público da foto, para gravar no banco e exibir na vitrine. */
export function reviewPhotoPublicUrl(supabaseUrl: string, path: string): string {
  return `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${REVIEW_PHOTO_BUCKET}/${path}`;
}

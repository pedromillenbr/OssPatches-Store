import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

/**
 * Pedido pago, lido do Banco de Dados, para a página de avaliação.
 *
 * Vem do banco e não da planilha de propósito: a planilha guarda o pedido em
 * uma linha só, com o NOME do produto, sem o identificador. Para saber que
 * produto está sendo avaliado — e para conferir que ele estava mesmo naquele
 * pedido — precisamos do slug, que só existe aqui.
 */

export interface ReviewOrderItem {
  slug: string;
  name: string;
}

export interface ReviewOrder {
  authorName: string;
  firstName: string;
  products: ReviewOrderItem[];
}

/** Só faz sentido avaliar o que já foi pago. */
const PAID = new Set(['confirmed', 'processing', 'shipped', 'delivered']);

interface OrderRow {
  customer_name: string | null;
  status: string | null;
  items: { slug?: string; name?: string }[] | null;
}

/**
 * Devolve null quando o pedido não existe, ainda não foi pago ou não tem item
 * identificável — quem chama responde a mesma coisa nos três casos, para a
 * rota não servir de sonda.
 */
export async function getPaidOrderForReview(orderRef: string): Promise<ReviewOrder | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const { data, error } = await admin
    .from('orders')
    .select('customer_name, status, items')
    .eq('order_ref', orderRef)
    .maybeSingle();

  if (error) {
    console.error('[reviews] busca do pedido:', error.message);
    return null;
  }

  const order = data as OrderRow | null;
  if (!order || !PAID.has(order.status ?? '')) return null;

  // O mesmo produto pode vir duas vezes (tamanhos diferentes); para avaliar,
  // o que importa é o produto, uma vez só.
  const seen = new Set<string>();
  const products: ReviewOrderItem[] = [];
  for (const item of order.items ?? []) {
    const slug = String(item?.slug ?? '').trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    products.push({ slug, name: String(item?.name ?? slug) });
  }

  if (products.length === 0) return null;

  const fullName = String(order.customer_name ?? '').trim();
  const parts = fullName.split(/\s+/).filter(Boolean);

  // Publicamos primeiro nome + inicial do sobrenome: identifica sem expor.
  const authorName =
    parts.length > 1
      ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
      : parts[0] || 'Cliente';

  return { authorName, firstName: parts[0] ?? '', products };
}

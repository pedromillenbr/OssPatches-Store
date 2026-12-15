import { getAllProducts } from '@/services/products';
import type { CartItem } from '@/types';

/**
 * Subtotal em dólar do carrinho, para a tela de pagamento internacional.
 *
 * Os preços em USD são FIXOS no catálogo (basePriceUSD / customPriceUSD) —
 * não são o preço em real convertido por câmbio. Esta função repete no
 * navegador a mesma conta que o servidor faz em priceVerifier, para o valor
 * que a pessoa lê antes de clicar ser o mesmo que o PayPal vai cobrar.
 *
 * Antes a tela mostrava `total em real × taxa de câmbio fixa`, enquanto a
 * cobrança saía pelo preço do catálogo: dois números diferentes para a mesma
 * compra, e quem estava comprando via o maior.
 *
 * Devolve null se algum item não tiver preço internacional — nesse caso a
 * venda internacional é recusada no servidor, e não há número a exibir.
 */
export function cartSubtotalUSD(items: CartItem[]): number | null {
  const byId = new Map(getAllProducts().map((p) => [p.id, p]));

  let total = 0;
  for (const item of items) {
    const product = byId.get(item.productId);
    if (!product) return null;

    const isCustom =
      item.customization?.type === 'custom' || item.customization?.type === 'team';
    const unit = isCustom ? product.customPriceUSD : product.basePriceUSD;
    if (!unit || unit <= 0) return null;

    total += unit * item.quantity;
  }

  return Math.round(total * 100) / 100;
}

/**
 * Preço unitário em dólar de um item, pelo catálogo. Usado também na medição
 * de compra internacional, para o relatório não misturar real com dólar.
 */
export function itemUnitPriceUSD(item: CartItem): number {
  const product = getAllProducts().find((p) => p.id === item.productId);
  if (!product) return 0;
  const isCustom =
    item.customization?.type === 'custom' || item.customization?.type === 'team';
  return (isCustom ? product.customPriceUSD : product.basePriceUSD) ?? 0;
}

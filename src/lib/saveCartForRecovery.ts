import { useCartStore } from '@/store/cartStore';
import type { CustomerIdentification } from '@/types';
import { getVisitorId } from '@/lib/funnel';

/**
 * Manda o carrinho atual para o servidor guardar, junto do e-mail informado no
 * primeiro passo do checkout. É o que permite o lembrete caso a pessoa não
 * finalize.
 *
 * Silencioso e sem await de propósito: ninguém pode esperar por isto para
 * avançar no checkout, e uma falha aqui não pode aparecer para o cliente.
 */
export function saveCartForRecovery(customer: CustomerIdentification): void {
  try {
    const items = useCartStore.getState().items;
    if (items.length === 0) return;

    void fetch('/api/cart/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: customer.email,
        name: customer.name,
        // O telefone vem do primeiro passo do checkout. Sem ele não dá para
        // chamar no WhatsApp quem parou no meio — e o WhatsApp é o canal que
        // de fato responde.
        phone: customer.phone,
        items,
        currency: customer.countryCode === 'BR' ? 'BRL' : 'USD',
        // Liga o carrinho às etapas do funil (painel: "parou em").
        visitorId: getVisitorId(),
      }),
      // A pessoa pode fechar a aba logo em seguida; keepalive faz a requisição
      // sobreviver a isso.
      keepalive: true,
    }).catch(() => {
      /* bastidor — o checkout não pode parar por causa disto */
    });
  } catch {
    /* idem */
  }
}

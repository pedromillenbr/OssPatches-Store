import { useState } from 'react';
import { Product, PatchProduct, ShippingOption, CartItem } from '@/types';
import { quoteBrazilianShipping, formatCEP } from '@/services/shipping';
import { formatPrice } from '@/services/products';
import { CONFIG } from '@/config';

/**
 * Frete e prazo calculados na própria página do produto.
 *
 * POR QUE EXISTE: o custo total só aparecia na quarta tela do checkout, depois
 * de nome, CPF, WhatsApp e endereço. Quase metade de quem chegava lá desistia
 * ao ver o valor do frete, que vai de R$ 4 a R$ 72 conforme o CEP. Aqui a
 * pessoa descobre antes de investir dez minutos preenchendo formulário — e
 * quem desiste, desiste barato.
 *
 * A cotação é a mesma do checkout (/api/shipping/quote), para o número não
 * mudar entre uma tela e outra.
 */

interface Props {
  product: Product | PatchProduct;
  /** Tamanho usado na estimativa — o peso da faixa muda com ele. */
  size?: string;
}

function isBelt(p: Product | PatchProduct): p is Product {
  return p.category === 'belt-adult' || p.category === 'belt-kids';
}

export default function ShippingEstimate({ product, size }: Props) {
  const [cep, setCep] = useState('');
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<ShippingOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const digits = cep.replace(/\D/g, '');

  const calcular = async () => {
    if (digits.length !== 8) {
      setError('Digite os 8 números do CEP.');
      return;
    }

    setLoading(true);
    setError(null);
    setOptions(null);

    // Uma unidade na configuração padrão: é a estimativa honesta para quem
    // ainda está decidindo. O valor final sai no checkout, com o carrinho
    // fechado.
    const item: CartItem = {
      cartId: `estimativa-${product.id}`,
      productId: product.id,
      slug: product.slug,
      name: product.name,
      category: product.category,
      price: product.basePrice,
      quantity: 1,
      customization: isBelt(product)
        ? ({ type: 'standard', size: size ?? 'A2', degree: 0 } as CartItem['customization'])
        : ({ type: 'standard' } as CartItem['customization']),
      image: product.images?.[0] ?? '',
    };

    try {
      const opts = await quoteBrazilianShipping(digits, [item]);
      setOptions(opts);
    } catch {
      setError('Não consegui calcular para esse CEP. Confira o número ou tente de novo.');
    } finally {
      setLoading(false);
    }
  };

  const maisBarata = options?.[0];

  return (
    <div className="rounded-lg border border-brand-gray-200 p-4">
      <p className="text-xs font-bold uppercase tracking-wider text-brand-gray-500">
        Frete e prazo
      </p>

      <div className="mt-3 flex gap-2">
        <input
          type="text"
          inputMode="numeric"
          value={cep}
          onChange={(e) => setCep(formatCEP(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void calcular();
          }}
          placeholder="00000-000"
          aria-label="Seu CEP"
          className="w-36 rounded border border-brand-gray-200 px-3 py-2 text-sm outline-none transition-colors focus:border-brand-black"
        />
        <button
          type="button"
          onClick={() => void calcular()}
          disabled={loading}
          className="rounded bg-brand-black px-4 py-2 text-sm font-semibold text-white transition-opacity disabled:opacity-50"
        >
          {loading ? 'Calculando…' : 'Calcular'}
        </button>
      </div>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {options && options.length === 0 && (
        <p className="mt-3 text-sm text-brand-gray-600">
          Nenhuma transportadora atende esse CEP. Fale com a gente no WhatsApp que a gente dá um
          jeito.
        </p>
      )}

      {maisBarata && (
        <div className="mt-3 space-y-1">
          {options!.map((o) => (
            <div key={o.id} className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-brand-gray-600">
                {o.name} · {o.days}
              </span>
              <span className="font-bold text-brand-black">
                {o.price === 0 ? 'Grátis' : formatPrice(o.price)}
              </span>
            </div>
          ))}
          <p className="pt-1 text-xs text-brand-gray-400">
            Para 1 unidade. O prazo começa a contar depois da postagem, em até 7 dias úteis.
          </p>
        </div>
      )}

      {maisBarata && maisBarata.price > 0 && (
        <p className="mt-2 text-xs font-medium text-emerald-700">
          Acima de {formatPrice(CONFIG.freeShippingThreshold)} o frete é por nossa conta.
        </p>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { NextSeo } from 'next-seo';
import toast from 'react-hot-toast';
import Layout from '@/components/layout/Layout';
import Button from '@/components/ui/Button';
import { supabase } from '@/lib/supabase';
import {
  REVIEW_PHOTO_BUCKET,
  REVIEW_PHOTO_EXT_BY_TYPE,
  REVIEW_PHOTO_MAX_BYTES,
  REVIEW_PHOTO_MAX_COUNT,
} from '@/lib/reviewPhotos';

interface OrderProduct {
  slug: string;
  name: string;
}

interface UploadedPhoto {
  path: string;
  preview: string;
}

/**
 * Página que o cliente abre pelo link do WhatsApp depois da entrega
 * (/avaliar?pedido=OSS-...).
 *
 * O número do pedido já identifica a compra, então não pedimos nome, e-mail
 * nem login: nota, uma linha de texto e, se a pessoa quiser, a foto da peça no
 * tatame. Quanto menos campos, mais avaliação chega.
 */
export default function AvaliarPage() {
  const router = useRouter();
  const pedido = typeof router.query.pedido === 'string' ? router.query.pedido : '';

  const [loading, setLoading] = useState(true);
  const [firstName, setFirstName] = useState<string>('');
  const [products, setProducts] = useState<OrderProduct[]>([]);
  const [notFound, setNotFound] = useState(false);

  const [slug, setSlug] = useState('');
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState('');
  const [photos, setPhotos] = useState<UploadedPhoto[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!router.isReady) return;
    if (!pedido) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    let active = true;
    fetch(`/api/reviews/order?pedido=${encodeURIComponent(pedido)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        if (!data?.found) {
          setNotFound(true);
        } else {
          setFirstName(data.firstName ?? '');
          setProducts(data.products ?? []);
          if (data.products?.length === 1) setSlug(data.products[0].slug);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setNotFound(true);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [router.isReady, pedido]);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      if (!files?.length) return;
      const livres = REVIEW_PHOTO_MAX_COUNT - photos.length;
      if (livres <= 0) {
        toast.error(`Máximo de ${REVIEW_PHOTO_MAX_COUNT} fotos.`);
        return;
      }

      setUploading(true);
      for (const file of Array.from(files).slice(0, livres)) {
        if (!REVIEW_PHOTO_EXT_BY_TYPE[file.type]) {
          toast.error(`${file.name}: mande em JPG, PNG ou WebP.`);
          continue;
        }
        if (file.size > REVIEW_PHOTO_MAX_BYTES) {
          toast.error(`${file.name}: a foto precisa ter até 8 MB.`);
          continue;
        }

        try {
          const res = await fetch('/api/reviews/photo-url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contentType: file.type, size: file.size }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || 'Falha ao preparar o envio');

          const { error } = await supabase.storage
            .from(REVIEW_PHOTO_BUCKET)
            .uploadToSignedUrl(data.path, data.token, file);
          if (error) throw error;

          setPhotos((prev) => [...prev, { path: data.path, preview: URL.createObjectURL(file) }]);
        } catch (err) {
          console.error('[avaliar] upload:', err);
          toast.error('Não consegui enviar essa foto. Tente de novo.');
        }
      }
      setUploading(false);
    },
    [photos.length]
  );

  const remover = (path: string) => {
    setPhotos((prev) => {
      const alvo = prev.find((p) => p.path === path);
      if (alvo) URL.revokeObjectURL(alvo.preview);
      return prev.filter((p) => p.path !== path);
    });
  };

  const enviar = async () => {
    if (!slug) return toast.error('Escolha qual produto você está avaliando.');
    if (rating < 1) return toast.error('Dê a sua nota, de 1 a 5 estrelas.');

    setSending(true);
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderRef: pedido,
          productSlug: slug,
          rating,
          comment,
          photos: photos.map((p) => p.path),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Falha ao enviar');
      setSent(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível enviar agora.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Layout>
      <NextSeo title="Avaliar minha compra | OssPatches" noindex nofollow />

      <div className="container-site max-w-2xl py-12 sm:py-16">
        {loading ? (
          <div className="space-y-4">
            <div className="h-8 w-2/3 animate-pulse rounded bg-brand-gray-100" />
            <div className="h-32 animate-pulse rounded bg-brand-gray-100" />
          </div>
        ) : notFound ? (
          <div className="text-center">
            <h1 className="text-2xl font-black text-brand-black">Pedido não encontrado</h1>
            <p className="mt-3 text-brand-gray-600">
              Confira se o link veio completo. Se continuar assim, me chame no WhatsApp que eu
              resolvo na hora.
            </p>
            <Link href="/" className="mt-6 inline-block text-sm font-semibold underline">
              Voltar para a loja
            </Link>
          </div>
        ) : sent ? (
          <div className="text-center">
            <p className="text-5xl" aria-hidden="true">
              🥋
            </p>
            <h1 className="mt-4 text-2xl font-black text-brand-black">
              Obrigado{firstName ? `, ${firstName}` : ''}!
            </h1>
            <p className="mt-3 text-brand-gray-600">
              Sua avaliação chegou. Ela aparece na página do produto assim que passar pela
              conferência — normalmente no mesmo dia.
            </p>
            <Link href="/" className="mt-6 inline-block text-sm font-semibold underline">
              Ver a loja
            </Link>
          </div>
        ) : (
          <>
            <h1 className="text-3xl font-black tracking-tight text-brand-black">
              {firstName ? `Oss, ${firstName}!` : 'Oss!'} Como foi?
            </h1>
            <p className="mt-2 text-brand-gray-600">
              Leva meia dúzia de toques. Sua avaliação aparece na página do produto e ajuda quem
              está na dúvida se compra de uma marca nova.
            </p>

            {products.length > 1 && (
              <div className="mt-8">
                <p className="text-xs font-bold uppercase tracking-wider text-brand-gray-500">
                  Qual produto
                </p>
                <div className="mt-3 space-y-2">
                  {products.map((p) => (
                    <button
                      key={p.slug}
                      type="button"
                      onClick={() => setSlug(p.slug)}
                      className={`w-full rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors ${
                        slug === p.slug
                          ? 'border-brand-black bg-brand-black text-white'
                          : 'border-brand-gray-200 bg-white text-brand-black hover:border-brand-gray-400'
                      }`}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {products.length === 1 && (
              <p className="mt-6 text-sm text-brand-gray-500">
                Avaliando: <span className="font-semibold text-brand-black">{products[0].name}</span>
              </p>
            )}

            <div className="mt-8">
              <p className="text-xs font-bold uppercase tracking-wider text-brand-gray-500">
                Sua nota
              </p>
              <div className="mt-3 flex gap-1" onMouseLeave={() => setHover(0)}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-label={`${n} estrela${n > 1 ? 's' : ''}`}
                    onClick={() => setRating(n)}
                    onMouseEnter={() => setHover(n)}
                    className="p-1 transition-transform hover:scale-110"
                  >
                    <svg
                      width={36}
                      height={36}
                      viewBox="0 0 20 20"
                      fill={n <= (hover || rating) ? '#FACC15' : '#E5E7EB'}
                    >
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-8">
              <label
                htmlFor="comment"
                className="text-xs font-bold uppercase tracking-wider text-brand-gray-500"
              >
                O que você achou
              </label>
              <textarea
                id="comment"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={1000}
                rows={4}
                placeholder="Como chegou, como ficou no treino, o que você diria para quem está pensando em comprar."
                className="mt-3 w-full resize-y rounded-lg border border-brand-gray-200 px-4 py-3 text-sm outline-none transition-colors focus:border-brand-black"
              />
            </div>

            <div className="mt-8">
              <p className="text-xs font-bold uppercase tracking-wider text-brand-gray-500">
                Foto da sua peça{' '}
                <span className="font-medium normal-case tracking-normal text-brand-gray-400">
                  (opcional, até {REVIEW_PHOTO_MAX_COUNT})
                </span>
              </p>
              <p className="mt-1 text-xs text-brand-gray-500">
                É o que mais ajuda quem está decidindo: a peça de verdade, no tatame, não na foto do
                catálogo.
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-3">
                {photos.map((p) => (
                  <div key={p.path} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={p.preview}
                      alt="Foto enviada"
                      className="h-24 w-24 rounded-lg border border-brand-gray-200 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => remover(p.path)}
                      aria-label="Remover foto"
                      className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-brand-black text-sm text-white"
                    >
                      ×
                    </button>
                  </div>
                ))}

                {photos.length < REVIEW_PHOTO_MAX_COUNT && (
                  <label className="flex h-24 w-24 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-brand-gray-300 text-center text-xs text-brand-gray-500 transition-colors hover:border-brand-black hover:text-brand-black">
                    {uploading ? (
                      <span className="h-5 w-5 animate-spin rounded-full border-2 border-brand-gray-300 border-t-brand-black" />
                    ) : (
                      <>
                        <span className="text-xl leading-none">+</span>
                        <span className="mt-1 px-1">Adicionar foto</span>
                      </>
                    )}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        void handleFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                )}
              </div>
            </div>

            <Button
              className="mt-10"
              fullWidth
              size="lg"
              loading={sending}
              disabled={uploading}
              onClick={enviar}
            >
              Enviar avaliação
            </Button>

            <p className="mt-4 text-center text-xs text-brand-gray-400">
              Publicamos seu primeiro nome e a inicial do sobrenome. Nada de e-mail, telefone ou
              endereço.
            </p>
          </>
        )}
      </div>
    </Layout>
  );
}

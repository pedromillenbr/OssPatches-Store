import { Resend } from 'resend';
import { Order, CartItem } from '@/types';
import { CONFIG } from '@/config';
import { COMPANY } from '@/config/company';
import type { NewAccount } from '@/lib/autoAccount';

// Criado só na hora de enviar. `new Resend()` sem chave lança — no topo do
// arquivo isso derrubava com 500 toda rota que importa este módulo (checkout,
// webhook, cron, admin), mesmo as que nem iam mandar e-mail.
let client: Resend | null = null;
const resend = () => (client ??= new Resend(process.env.RESEND_API_KEY));
type SendPayload = Parameters<Resend['emails']['send']>[0];
// Remetente da loja. Enquanto o domínio não estiver verificado na Resend, o
// padrão `onboarding@resend.dev` só entrega para o dono da conta — em produção
// defina RESEND_FROM_EMAIL como: OssPatches <pedidos@osspatches.com>
const FROM = process.env.RESEND_FROM_EMAIL || 'OssPatches <onboarding@resend.dev>';

// O endereço do remetente não tem caixa de entrada, então a resposta do cliente
// é desviada para o e-mail que a loja lê de verdade.
const REPLY_TO = process.env.RESEND_REPLY_TO || 'osspatches@gmail.com';

/**
 * Envia e registra a falha. A Resend devolve o erro em vez de lançar — sem
 * olhar o `error`, um e-mail recusado (remetente não verificado, endereço
 * inválido) sumia em silêncio e o cliente ficava sem confirmação.
 */
async function deliver(label: string, payload: SendPayload) {
  const { data, error } = await resend().emails.send(payload);
  if (error) {
    console.error(`[email] ${label} falhou:`, error.message);
    return;
  }
  console.log(`[email] ${label} enviado (${data?.id})`);
}

function formatPrice(value: number, currency = 'BRL'): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(value);
}

/**
 * Botão de acompanhamento. Quem compra sem conta não tem "Meus pedidos", então
 * este link do e-mail é o caminho dessa pessoa para saber do pedido sozinha.
 */
function trackingCta(): string {
  const url = `${CONFIG.siteUrl}/rastrear`;
  return `
    <div style="margin-top:28px;text-align:center">
      <a href="${url}" style="display:inline-block;background:#000;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px 32px">
        Acompanhar meu pedido
      </a>
      <p style="margin:10px 0 0;font-size:13px;color:#888">
        Use o número do pedido acima e este e-mail.
      </p>
    </div>`;
}

/**
 * Bloco da conta criada sozinha no pagamento. Entra no lugar do botão de
 * rastrear: com a conta, o cliente acompanha o pedido em "Meus pedidos". Vai
 * dentro da confirmação para não chegarem dois e-mails no mesmo minuto.
 */
function accountCta(account: NewAccount): string {
  return `
    <div style="margin-top:28px;padding:24px 20px;background:#f9f9f9;border:1px solid #eee;text-align:center">
      <p style="margin:0 0 6px;font-size:16px;font-weight:700;color:#000">Sua conta está pronta</p>
      <p style="margin:0 0 18px;font-size:14px;color:#555;line-height:1.6">
        Criamos uma conta com este e-mail para você acompanhar o pedido e não digitar
        seus dados de novo na próxima compra. Falta só escolher uma senha.
      </p>
      <a href="${esc(account.passwordUrl)}" style="display:inline-block;background:#000;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px 32px">
        Criar minha senha
      </a>
      <p style="margin:12px 0 0;font-size:12px;color:#888;line-height:1.6">
        O botão funciona uma vez e por tempo limitado. Se expirar, peça outro em
        <a href="${CONFIG.siteUrl}/senha-perdida" style="color:#000">${CONFIG.siteUrl.replace(/^https?:\/\//, '')}/senha-perdida</a>.
        Não quer ter conta? Responda este e-mail que a gente apaga.
      </p>
    </div>`;
}

/**
 * Escapa texto vindo do cliente antes de entrar no HTML do e-mail. Sem isso,
 * alguém podia colocar links/HTML no nome ou endereço e usar nosso remetente
 * oficial para mandar phishing a qualquer e-mail.
 */
function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "Patch 1: P · circulo · Diâm. 10cm | Patch 2: ..." para o Kit de Patches. */
function kitDetail(c: Record<string, unknown>): string {
  if (!Array.isArray(c.items)) return '';
  return (c.items as Record<string, unknown>[])
    .map((p, index) => `Patch ${index + 1}: ${esc(p.size)} · ${esc(p.format)} · ${esc(p.dimensions)}`)
    .join(' | ');
}

/**
 * Faixa com nome bordado não tem troca por arrependimento (ver
 * /trocas-e-devolucoes). O único momento de corrigir um erro de digitação é
 * antes da produção — por isso o aviso vai logo na confirmação.
 */
function customNameNotice(order: Order): string {
  const hasName = order.items.some(
    (item) => (item.customization as unknown as Record<string, unknown> | undefined)?.embroideredName
  );
  if (!hasName) return '';
  return `
    <div style="margin-top:20px;padding:16px 20px;background:#fef2f2;border:1px solid #fecaca;border-radius:4px">
      <p style="margin:0;font-size:14px;color:#991b1b;line-height:1.6">
        <strong>Confira o nome bordado acima.</strong> Se tiver algum erro, responda este
        e-mail agora: enquanto a produção não começou, ainda dá para corrigir. Depois de
        bordada, a faixa personalizada não tem troca nem devolução por arrependimento
        (defeitos de fabricação continuam garantidos).
      </p>
    </div>`;
}

function itemsTable(order: Order): string {
  return order.items
    .map((item) => {
      // Pedido lido da planilha chega sem personalização nem preço. Sem estas
      // guardas o e-mail de "Pagamento confirmado" quebrava antes de sair.
      const c = (item.customization ?? {}) as unknown as Record<string, unknown>;
      const price = Number(item.price);
      const detail = [
        c.size ? `Tam: ${esc(c.size)}` : '',
        'degree' in c ? `Grau: ${esc(c.degree)}` : '',
        c.embroideredName ? `Nome: ${esc(c.embroideredName)}` : '',
        c.embroideredName
          ? `Bordado: ${esc(c.nameFont === 'manuscrita' ? 'Brush Script' : 'Brantford New')} · ${esc(
              c.nameColor === 'branco' ? 'Branco' : 'Dourado'
            )}`
          : '',
        c.format ? `Formato: ${esc(c.format)}` : '',
        c.dimensions ? `Medidas: ${esc(c.dimensions)}` : '',
        kitDetail(c),
      ]
        .filter(Boolean)
        .join(' | ');

      return `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid #eee;font-size:14px;color:#333">
            ${esc(item.name)}${detail ? `<br><span style="color:#888;font-size:12px">${detail}</span>` : ''}
          </td>
          <td style="padding:10px 0;border-bottom:1px solid #eee;font-size:14px;color:#333;text-align:right">
            ${Number.isFinite(price) && price > 0 ? formatPrice(price, order.currency) : ''}
          </td>
        </tr>`;
    })
    .join('');
}

function baseLayout(content: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;padding:40px 0">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;max-width:600px;width:100%">
        <!-- Header -->
        <tr>
          <td align="center" style="background:#000;padding:30px 40px 26px">
            <a href="${CONFIG.siteUrl}" style="color:#fff;text-decoration:none;font-size:26px;font-weight:900;letter-spacing:4px">OSSPATCHES</a>
            <p style="margin:6px 0 0;color:#9a9a9a;font-size:11px;letter-spacing:2px">FAIXAS &amp; PATCHES DE JIU-JITSU</p>
          </td>
        </tr>
        <tr><td style="background:#DC2626;height:4px;line-height:4px;font-size:0">&nbsp;</td></tr>
        <!-- Content -->
        <tr><td style="padding:40px">${content}</td></tr>
        <!-- Footer -->
        <tr>
          <td style="background:#fafafa;padding:26px 40px;border-top:1px solid #eee;text-align:center">
            <p style="margin:0;font-size:13px;color:#555">
              Precisa de ajuda?
              <a href="https://wa.me/${COMPANY.whatsapp}" style="color:#000;font-weight:700;text-decoration:none">WhatsApp</a>
              &nbsp;·&nbsp;
              <a href="${CONFIG.social.instagram}" style="color:#000;font-weight:700;text-decoration:none">Instagram</a>
              &nbsp;·&nbsp; ou responda este e-mail
            </p>
            <p style="margin:8px 0 0;font-size:12px;color:#999">© ${new Date().getFullYear()} OssPatches — Todos os direitos reservados</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export async function sendOrderConfirmationEmail(
  order: Order,
  account?: NewAccount | null
): Promise<void> {
  if (!process.env.RESEND_API_KEY) return;

  const isBrazil = order.currency === 'BRL';
  const shippingName = esc(order.shipping?.name || (isBrazil ? 'A calcular' : 'Internacional'));
  const shippingDays = esc(order.shipping?.days || '');

  const content = `
    <h1 style="margin:0 0 8px;font-size:24px;color:#000">Pedido recebido!</h1>
    <p style="margin:0 0 24px;color:#555;font-size:15px">
      Olá, <strong>${esc(order.customer.name.split(' ')[0])}</strong>! Recebemos seu pedido e já estamos preparando tudo com carinho.
    </p>

    <div style="background:#f9f9f9;border-left:4px solid #000;padding:16px 20px;margin-bottom:28px">
      <p style="margin:0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px">Número do pedido</p>
      <p style="margin:4px 0 0;font-size:20px;font-weight:900;color:#000;font-family:monospace">${order.id}</p>
    </div>

    <h2 style="font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#888;margin:0 0 12px;border-bottom:1px solid #eee;padding-bottom:8px">Itens do pedido</h2>
    <table width="100%" cellpadding="0" cellspacing="0">
      ${itemsTable(order)}
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px">
      <tr>
        <td style="padding:6px 0;font-size:14px;color:#555">Subtotal</td>
        <td style="padding:6px 0;font-size:14px;color:#555;text-align:right">${formatPrice(order.subtotal, order.currency)}</td>
      </tr>
      ${order.discountAmount ? `
      <tr>
        <td style="padding:6px 0;font-size:14px;color:#16a34a">Cupom ${esc(order.couponCode)} (${esc(order.discountPercent)}%)</td>
        <td style="padding:6px 0;font-size:14px;color:#16a34a;text-align:right">-${formatPrice(order.discountAmount, order.currency)}</td>
      </tr>` : ''}
      <tr>
        <td style="padding:6px 0;font-size:14px;color:#555">Frete (${shippingName}${shippingDays ? ` · ${shippingDays}` : ''})</td>
        <td style="padding:6px 0;font-size:14px;color:#555;text-align:right">${formatPrice(order.shippingCost, order.currency)}</td>
      </tr>
      <tr>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#000;border-top:2px solid #000">Total</td>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#000;text-align:right;border-top:2px solid #000">${formatPrice(order.total, order.currency)}</td>
      </tr>
    </table>

    ${customNameNotice(order)}

    <div style="margin-top:28px;padding:20px;background:#f9f9f9;border:1px solid #eee">
      <p style="margin:0 0 12px;font-size:14px;font-weight:700;color:#000">Entrega</p>
      <p style="margin:0;font-size:14px;color:#555;line-height:1.6">
        ${esc(order.address.street)}${order.address.number ? `, ${esc(order.address.number)}` : ''}${order.address.complement ? ` — ${esc(order.address.complement)}` : ''}<br>
        ${esc(order.address.city)}${order.address.state ? `, ${esc(order.address.state)}` : ''} — ${esc(order.address.country)}<br>
        CEP: ${esc(order.address.zipCode)}
      </p>
    </div>

    <div style="margin-top:28px;padding:16px 20px;background:#fffbeb;border:1px solid #fde68a;border-radius:4px">
      <p style="margin:0;font-size:14px;color:#92400e">
        ${order.payment.method === 'pix'
          ? 'Aguardando confirmação do Pix. Assim que identificarmos o pagamento, você receberá um novo e-mail.'
          : 'Seu pedido está confirmado. Entraremos em contato assim que for enviado.'}
      </p>
    </div>

    ${account ? accountCta(account) : trackingCta()}`;

  await deliver(`pedido ${order.id}`, {
    from: FROM,
    replyTo: REPLY_TO,
    to: order.customer.email,
    subject: `Pedido ${order.id.replace(/[^\w-]/g, '')} recebido — OssPatches`,
    html: baseLayout(content),
  });
}

export async function sendPaymentConfirmedEmail(
  order: Order,
  account?: NewAccount | null
): Promise<void> {
  if (!process.env.RESEND_API_KEY) return;

  // O mesmo e-mail sai para Pix e para cartão que ficou em análise e foi
  // aprovado depois pelo webhook — não dá para afirmar que foi Pix.
  const paidWith = order.payment?.method === 'pix' ? 'Seu Pix foi recebido' : 'Seu pagamento foi aprovado';

  const content = `
    <h1 style="margin:0 0 8px;font-size:24px;color:#16a34a">Pagamento confirmado!</h1>
    <p style="margin:0 0 24px;color:#555;font-size:15px">
      ${paidWith} com sucesso. Agora é com a gente — já estamos preparando seu pedido.
    </p>

    <div style="background:#f0fdf4;border-left:4px solid #16a34a;padding:16px 20px;margin-bottom:28px">
      <p style="margin:0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px">Número do pedido</p>
      <p style="margin:4px 0 0;font-size:20px;font-weight:900;color:#000;font-family:monospace">${order.id}</p>
    </div>

    <h2 style="font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#888;margin:0 0 12px;border-bottom:1px solid #eee;padding-bottom:8px">Itens do pedido</h2>
    <table width="100%" cellpadding="0" cellspacing="0">
      ${itemsTable(order)}
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px">
      <tr>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#000;border-top:2px solid #000">Total pago</td>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#16a34a;text-align:right;border-top:2px solid #000">${formatPrice(order.total, order.currency)}</td>
      </tr>
    </table>

    ${customNameNotice(order)}

    <div style="margin-top:28px;padding:20px;background:#f9f9f9;border:1px solid #eee">
      <p style="margin:0 0 8px;font-size:14px;font-weight:700;color:#000">Próximos passos</p>
      <p style="margin:0;font-size:14px;color:#555;line-height:1.8">
        1. Seu pedido entra em produção<br>
        2. Produção e postagem: até 7 dias úteis<br>
        3. Assim que postarmos, enviamos o código de rastreio pelo WhatsApp — ele também aparece em
        <a href="${CONFIG.siteUrl}/rastrear" style="color:#000">Rastrear pedido</a>, no site
      </p>
    </div>

    ${account ? accountCta(account) : trackingCta()}`;

  await deliver(`pagamento ${order.id}`, {
    from: FROM,
    replyTo: REPLY_TO,
    to: order.customer.email,
    subject: `Pagamento confirmado — Pedido ${order.id}`,
    html: baseLayout(content),
  });
}

/**
 * Aviso de que a conta foi criada sozinha depois da compra, com o link para
 * escolher a senha. Sem este e-mail a conta existiria sem o cliente saber.
 */
export async function sendAccountCreatedEmail(input: {
  email: string;
  firstName?: string | null;
  passwordUrl: string;
}): Promise<void> {
  if (!process.env.RESEND_API_KEY) return;

  const greeting = input.firstName ? `, ${esc(input.firstName)}` : '';

  const content = `
    <h1 style="margin:0 0 8px;font-size:24px;color:#000">Sua conta está pronta${greeting}</h1>
    <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6">
      Criamos uma conta na OssPatches com este e-mail para você acompanhar seu pedido
      e não precisar digitar seus dados de novo na próxima compra. Falta só escolher uma senha.
    </p>

    <div style="margin:0 0 24px;text-align:center">
      <a href="${esc(input.passwordUrl)}" style="display:inline-block;background:#000;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px 32px">
        Criar minha senha
      </a>
    </div>

    <p style="margin:0 0 12px;color:#888;font-size:13px;line-height:1.6">
      O botão funciona uma vez e por tempo limitado. Se ele expirar, peça um novo em
      <a href="${CONFIG.siteUrl}/senha-perdida" style="color:#000">${CONFIG.siteUrl.replace(/^https?:\/\//, '')}/senha-perdida</a>.
    </p>
    <p style="margin:0;color:#888;font-size:13px;line-height:1.6">
      Não quer ter conta? É só responder este e-mail que a gente apaga.
    </p>`;

  // A Resend devolve o erro em vez de lançar. Sem registrar, a conta seria
  // criada e o cliente nunca saberia — e nós também não.
  const { error } = await resend().emails.send({
    from: FROM,
    replyTo: REPLY_TO,
    to: input.email,
    subject: 'Sua conta na OssPatches — crie sua senha',
    html: baseLayout(content),
  });
  if (error) console.error('[email] conta criada:', error.message);
}

/**
 * Lembrete de carrinho abandonado. Um por carrinho, sem desconto: a ideia é
 * lembrar de algo que a pessoa escolheu, não comprar a venda de volta.
 *
 * O link de descadastro não é enfeite — sem ele, o lembrete vira spam, e
 * marcação de spam derruba a entrega dos e-mails de pedido também.
 */
/**
 * Textos dos três toques. Mudam de tom, não de oferta: o primeiro supõe que a
 * pessoa foi interrompida, o segundo se oferece para ajudar na dúvida mais
 * comum (tamanho), o terceiro é a última chamada e assume isso abertamente.
 * Não inventamos desconto nem prazo que a loja não prometeu.
 */
const CART_TOUCHES = {
  1: {
    subject: 'Suas peças ainda estão no carrinho — OssPatches',
    title: 'Você esqueceu algo no carrinho',
    lead: 'Suas peças continuam guardadas. É só voltar de onde parou — em um clique o carrinho volta montado.',
  },
  2: {
    subject: 'Ficou alguma dúvida sobre o tamanho? — OssPatches',
    title: 'Seu carrinho continua aqui',
    lead: 'Se travou no tamanho, a dúvida é quase sempre essa: meça sua faixa atual de ponta a ponta e compare com a tabela de medidas. Qualquer coisa, responda este e-mail que eu te ajudo a escolher.',
  },
  3: {
    subject: 'Última chamada do seu carrinho — OssPatches',
    title: 'Vou guardar isso aqui por último',
    lead: 'Este é o último lembrete — não quero encher sua caixa de entrada. Seu carrinho continua montado no link abaixo, e se for para outra hora, tudo bem.',
  },
} as const;

export async function sendAbandonedCartEmail(input: {
  email: string;
  firstName?: string | null;
  items: CartItem[];
  subtotal: number;
  currency: string;
  token: string;
  /** Qual dos três lembretes é este. Sem isso, o primeiro. */
  touch?: 1 | 2 | 3;
}): Promise<void> {
  if (!process.env.RESEND_API_KEY) return;

  const toque = CART_TOUCHES[input.touch ?? 1] ?? CART_TOUCHES[1];

  const greeting = input.firstName ? `, ${esc(input.firstName)}` : '';
  const backUrl = `${CONFIG.siteUrl}/recuperar?t=${encodeURIComponent(input.token)}`;
  const outUrl = `${CONFIG.siteUrl}/descadastrar?t=${encodeURIComponent(input.token)}`;

  const rows = input.items
    .map(
      (item) => `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid #eee;font-size:14px;color:#333">
            ${esc(item.name)}${item.quantity > 1 ? ` <span style="color:#888">×${esc(item.quantity)}</span>` : ''}
          </td>
          <td style="padding:10px 0;border-bottom:1px solid #eee;font-size:14px;color:#333;text-align:right">
            ${formatPrice(item.price * item.quantity, input.currency)}
          </td>
        </tr>`
    )
    .join('');

  const content = `
    <h1 style="margin:0 0 8px;font-size:24px;color:#000">${toque.title}${greeting}</h1>
    <p style="margin:0 0 24px;color:#555;font-size:15px">
      ${toque.lead}
    </p>

    <table width="100%" cellpadding="0" cellspacing="0">
      ${rows}
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px">
      <tr>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#000;border-top:2px solid #000">Subtotal</td>
        <td style="padding:12px 0 0;font-size:16px;font-weight:700;color:#000;text-align:right;border-top:2px solid #000">${formatPrice(input.subtotal, input.currency)}</td>
      </tr>
    </table>

    <div style="margin-top:28px;text-align:center">
      <a href="${backUrl}" style="display:inline-block;background:#000;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px 32px">
        Voltar para o meu carrinho
      </a>
    </div>

    <p style="margin:28px 0 0;font-size:13px;color:#888;line-height:1.7">
      Cada faixa e cada patch é produzido sob encomenda por aqui, um a um.
      Qualquer dúvida sobre tamanho ou personalização, é só responder este e-mail.
    </p>

    <p style="margin:20px 0 0;font-size:12px;color:#aaa;text-align:center">
      Não quer mais receber lembretes?
      <a href="${outUrl}" style="color:#888">Cancelar</a>.
    </p>`;

  await deliver('carrinho abandonado', {
    from: FROM,
    replyTo: REPLY_TO,
    to: input.email,
    subject: toque.subject,
    html: baseLayout(content),
  });
}

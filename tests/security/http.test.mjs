// Testes HTTP contra o servidor LOCAL (next dev, NODE_ENV=test, sem .env.local)
// e o Banco de Dados falso (mock-supabase.mjs). Nenhuma chamada a serviço real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = 'http://localhost:3999';
const MOCK = 'http://127.0.0.1:54399';
const WEBHOOK_SECRET = 'whsec-fake';
const NOTIF_KEY = crypto.createHmac('sha256', WEBHOOK_SECRET).update('notification_url').digest('hex').slice(0, 32);
const auth = (t) => (t ? { Authorization: `Bearer ${t}` } : {});

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...auth(token), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}
const writes = async () => (await fetch(MOCK + '/__writes')).json();
const reset = () => fetch(MOCK + '/__reset');

// Nada de stack trace, caminho de arquivo, SQL ou segredo no corpo da resposta.
function assertNoLeak(r) {
  assert.doesNotMatch(r.text, /\bat \S+ \(|node_modules|[A-Z]:\\|\/src\/|stack|service-fake|whsec-fake|cron-fake/i, `vazou detalhe interno: ${r.text.slice(0, 200)}`);
}

// ---------------------------------------------------------------- 9. matriz admin
const ADMIN_ROUTES = [
  ['GET', '/api/admin/funnel?days=7'],
  ['GET', '/api/admin/coupons'],
  ['GET', '/api/admin/sheet-link?orderRef=OSS-260101-AAAAAAAA'],
  ['GET', '/api/admin/artwork?path=2026-01/00000000-0000-0000-0000-000000000000.png'],
  ['POST', '/api/admin/order-update', { orderRef: 'OSS-260101-AAAAAAAA', status: 'processing' }],
  ['POST', '/api/admin/order-delete', { orderRef: 'OSS-260101-AAAAAAAA' }],
  ['POST', '/api/admin/import-orders', {}],
  ['POST', '/api/admin/check-payments', {}],
];

for (const [method, path, body] of ADMIN_ROUTES) {
  test(`admin ${method} ${path.split('?')[0]}: sem sessão / token inválido / cliente comum → negado; admin → passa`, async () => {
    await reset();
    for (const token of [undefined, 'tok-forjado', 'tok-user']) {
      const r = await call(method, path, { token, body });
      assert.ok([401, 403].includes(r.status), `${token ?? 'sem token'} recebeu ${r.status}`);
      assertNoLeak(r);
    }
    assert.deepEqual(await writes(), [], 'negado não pode gravar nada');
    const ok = await call(method, path, { token: 'tok-admin', body });
    assert.notEqual(ok.status, 401);
    assert.notEqual(ok.status, 403);
  });
}

test('cron: sem segredo / segredo errado → 401; correto → 200', async () => {
  assert.equal((await call('GET', '/api/cron/abandoned-carts')).status, 401);
  assert.equal((await call('GET', '/api/cron/abandoned-carts', { token: 'cron-errado' })).status, 401);
  assert.equal((await call('GET', '/api/cron/abandoned-carts', { token: 'cron-fake' })).status, 200);
});

// ------------------------------------------------- 4. XSS armazenado via rastreio
test('admin não grava link de rastreio javascript: (vira href na conta do cliente)', async () => {
  await reset();
  const r = await call('POST', '/api/admin/order-update', {
    token: 'tok-admin',
    body: { orderRef: 'OSS-260101-AAAAAAAA', status: 'shipped', trackingUrl: 'javascript:alert(document.domain)' },
  });
  assert.equal(r.status, 400, `esperado 400, veio ${r.status}`);
  assert.deepEqual(await writes(), []);
});

test('admin continua gravando link https válido', async () => {
  await reset();
  const r = await call('POST', '/api/admin/order-update', {
    token: 'tok-admin',
    body: { orderRef: 'OSS-260101-AAAAAAAA', status: 'shipped', trackingCode: 'AB123456789BR', trackingUrl: 'https://rastreio.exemplo.test/AB123456789BR' },
  });
  assert.equal(r.status, 200);
  const [w] = await writes();
  assert.equal(w.body.tracking_url, 'https://rastreio.exemplo.test/AB123456789BR');
});

// ------------------------------------------------------- 2. validação de entrada
test('frete: destino com tipo errado → 400 (não 500)', async () => {
  const r = await call('POST', '/api/shipping/quote', { body: { destination: 12345678, items: [{ productId: 'x' }] } });
  assert.equal(r.status, 400, `veio ${r.status}`);
  assertNoLeak(r);
});

test('frete: CEP curto/ excesso de itens → 400 antes de chamar a transportadora', async () => {
  assert.equal((await call('POST', '/api/shipping/quote', { body: { destination: '123', items: [{}] } })).status, 400);
  const many = Array.from({ length: 200 }, () => ({}));
  assert.equal((await call('POST', '/api/shipping/quote', { body: { destination: '01001000', items: many } })).status, 400);
});

test('webhook: corpo ausente/ inválido com chave válida → 400 (não 500)', async () => {
  const r = await call('POST', `/api/webhooks/mercadopago?key=${NOTIF_KEY}`, { body: 'null' });
  assert.ok(r.status < 500, `veio ${r.status}`);
  const r2 = await call('POST', `/api/webhooks/mercadopago?key=${NOTIF_KEY}`, { body: { type: 'payment', data: { id: '../../v1/customers/search' } } });
  assert.equal(r2.status, 400, `id não numérico deveria ser recusado antes de consultar o gateway; veio ${r2.status}`);
});

test('webhook: sem assinatura e sem chave → 401', async () => {
  const r = await call('POST', '/api/webhooks/mercadopago', { body: { type: 'payment', data: { id: '1' } } });
  assert.equal(r.status, 401);
});

test('carrinho: campos extras (role:"admin"), nome/preço forjados não são persistidos', async () => {
  await reset();
  const r = await call('POST', '/api/cart/save', {
    body: {
      email: 'vitima@exemplo.test', name: 'Fulano', role: 'admin', is_admin: true,
      items: [{ productId: 'faixa-branca-adulto', slug: 'faixa-branca-adulto', quantity: 1, price: 0.01,
        name: 'Seu pagamento falhou — ligue 0800 000 0000', image: 'https://evil.exemplo.test/x.png',
        role: 'admin', customization: { type: 'standard', role: 'admin', huge: 'x'.repeat(5000) } }],
    },
  });
  assert.equal(r.status, 204);
  const [w] = await writes();
  const saved = JSON.stringify(w.body);
  assert.doesNotMatch(saved, /"role"|is_admin|huge|evil\.exemplo|0800/, saved.slice(0, 300));
  assert.notEqual(w.body.items[0].price, 0.01);
});

test('carrinho: entrada válida continua aceita', async () => {
  await reset();
  const r = await call('POST', '/api/cart/save', {
    body: { email: 'ok@exemplo.test', name: 'Ok', items: [{ productId: 'faixa-branca-adulto', slug: 'faixa-branca-adulto', quantity: 2 }] },
  });
  assert.equal(r.status, 204);
  const [w] = await writes();
  assert.equal(w.body.items[0].quantity, 2);
});

test('pedido Pix: campos extras no cliente não chegam ao banco', async () => {
  await reset();
  const r = await call('POST', '/api/orders', {
    body: {
      payment: { method: 'pix' }, shippingCost: 0,
      customer: { name: 'Teste Fictício', email: 'pix@exemplo.test', countryCode: 'BR', country: 'Brasil', cpf: '529.982.247-25', role: 'admin', is_admin: true },
      address: { street: 'Rua Teste', number: '1', city: 'São Paulo', state: 'SP', country: 'Brasil', zipCode: '01001-000', role: 'admin' },
      items: [{ productId: 'faixa-branca-adulto', quantity: 1, price: 0.01 }],
    },
  });
  // Sem token do gateway o Pix falha (502) — de propósito: nada sai para fora.
  assert.equal(r.status, 502);
  assertNoLeak(r);
  const row = (await writes()).find((w) => w.path === '/rest/v1/orders');
  assert.ok(row, 'pedido espelhado no banco falso');
  assert.doesNotMatch(JSON.stringify(row.body), /"role"|is_admin/);
  assert.notEqual(row.body.subtotal, 0.01, 'preço vem do catálogo');
});

test('pedido: tipo errado e texto além do limite → 400', async () => {
  assert.equal((await call('POST', '/api/orders', { body: { payment: { method: 'pix' }, customer: 'x' } })).status, 400);
  const r = await call('POST', '/api/orders', { body: { payment: { method: 'pix' }, customer: { name: 'a'.repeat(5000), email: 'x' } } });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------- 11. respostas de erro
test('JSON malformado → 400 sem stack', async () => {
  const r = await call('POST', '/api/coupons/validate', { body: '{"code":' });
  assert.equal(r.status, 400, `veio ${r.status}`);
  assertNoLeak(r);
});

test('rota inexistente → 404; método errado → 405', async () => {
  assert.equal((await call('GET', '/api/nao-existe')).status, 404);
  assert.equal((await call('GET', '/api/orders')).status, 405);
});

test('rastreio público: pedido inexistente e e-mail errado dão a mesma resposta', async () => {
  const a = await call('POST', '/api/orders/track', { body: { orderRef: 'OSS-260101-AAAAAAAA', email: 'a@exemplo.test' } });
  const b = await call('POST', '/api/orders/track', { body: { orderRef: 'OSS-260101-BBBBBBBB', email: 'b@exemplo.test' } });
  assert.equal(a.status, 200);
  assert.equal(a.text, b.text);
});

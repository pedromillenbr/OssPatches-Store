# Testes de segurança (locais, dados fictícios)

Nada aqui fala com o Banco de Dados real, gateway ou e-mail.

- `rls.test.mjs` — RLS/IDOR em Postgres local (PGlite).
  `npm i --no-save @electric-sql/pglite@0.3` e depois `REPO=. node --test tests/security/rls.test.mjs`
- `http.test.mjs` — rotas da API contra o servidor local + Banco de Dados falso:
  1. `node tests/security/mock-supabase.mjs`
  2. `NODE_ENV=test NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=anon-fake SUPABASE_SERVICE_ROLE_KEY=service-fake MERCADO_PAGO_WEBHOOK_SECRET=whsec-fake CRON_SECRET=cron-fake npx next dev -p 3999`
     (`NODE_ENV=test` faz o Next NÃO carregar o `.env.local`, então nenhuma chave real entra)
  3. `node --test --test-concurrency=1 tests/security/http.test.mjs`
- `scan-bundle.mjs` — depois de `next build`, procura valores secretos do `.env.local` no que vai para o navegador (imprime só nomes).

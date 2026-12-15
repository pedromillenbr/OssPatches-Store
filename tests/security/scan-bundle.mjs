// Procura valores do .env.local (não-públicos) nos arquivos servidos ao navegador.
// Imprime só NOME da variável e arquivo — nunca o valor.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const repo = process.argv[2];
const env = Object.fromEntries(readFileSync(join(repo, '.env.local'), 'utf8').split(/\r?\n/)
  .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean)
  .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]));
const secrets = Object.entries(env).filter(([k, v]) => !k.startsWith('NEXT_PUBLIC_') && v.length >= 12
  && !['MELHOR_ENVIO_SANDBOX', 'PAYPAL_MODE', 'META_GRAPH_VERSION'].includes(k));
// Pedaços do valor (a chave privada tem quebras de linha; usamos um trecho do meio).
const needles = secrets.map(([k, v]) => [k, v.length > 80 ? v.slice(40, 80) : v]);
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
walk(join(repo, '.next/static'));
for (const p of ['.next/server/pages']) try { walk(join(repo, p)); } catch {}
const client = files.filter((f) => /\.(js|html|json|map|css|txt|rsc)$/.test(f) && !/[\/]server[\/].*\.js$/.test(f));
let hits = 0;
for (const f of client) { const t = readFileSync(f, 'utf8'); for (const [k, n] of needles) if (t.includes(n)) { hits++; console.log('VAZOU', k, 'em', f.slice(repo.length)); } }
const maps = files.filter((f) => f.endsWith('.map')).length;
console.log(`variáveis secretas checadas: ${needles.length} (${needles.map(([k]) => k).join(', ')})`);
console.log(`arquivos do navegador/HTML varridos: ${client.length}; source maps: ${maps}; ocorrências: ${hits}`);

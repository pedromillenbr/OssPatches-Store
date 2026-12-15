// Banco de Dados FALSO (imita só o necessário da API do Supabase). Dados fictícios.
// tok-admin → admin; tok-user → cliente comum; qualquer outro → 401.
import http from 'node:http';

const USERS = {
  'tok-admin': { id: '00000000-0000-0000-0000-0000000000ad', email: 'admin@exemplo.test' },
  'tok-user': { id: '00000000-0000-0000-0000-0000000000a1', email: 'cliente@exemplo.test' },
};
const writes = [];

http
  .createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const send = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === '/__writes') return send(200, writes);
      if (url.pathname === '/__reset') { writes.length = 0; return send(200, {}); }

      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (url.pathname === '/auth/v1/user') {
        const u = USERS[token];
        return u ? send(200, { ...u, aud: 'authenticated', role: 'authenticated' }) : send(401, { msg: 'invalid JWT' });
      }
      if (url.pathname === '/rest/v1/profiles' && req.method === 'GET') {
        const id = (url.searchParams.get('id') || '').replace(/^eq\./, '');
        return send(200, { is_admin: id === USERS['tok-admin'].id });
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        if (req.method !== 'GET') writes.push({ method: req.method, path: url.pathname, query: url.search, body: body ? JSON.parse(body) : null });
        return send(200, []);
      }
      return send(404, { message: 'not found' });
    });
  })
  .listen(54399, '127.0.0.1', () => console.log('mock supabase on 54399'));

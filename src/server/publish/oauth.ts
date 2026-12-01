/**
 * Desktop OAuth: the provider redirects the system browser to a loopback listener on a fixed
 * port (so the redirect URI you register never changes), PKCE where supported.
 */
import http from 'node:http';
import crypto from 'node:crypto';

export const OAUTH_PORT = Number(process.env.ARK_OAUTH_PORT ?? 53682);
export const redirectUri = (provider: string) => `http://localhost:${OAUTH_PORT}/callback/${provider}`;

export function pkce() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

interface Pending {
  provider: string;
  verifier: string;
  resolve(code: string): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, Pending>();
let server: http.Server | null = null;
let server6: http.Server | null = null; // localhost can resolve to ::1 on Windows

const page = (title: string, msg: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="background:#1b1f24;color:#f2f4f7;font:15px system-ui;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="color:#f5a623">${title}</h2><p>${msg}</p></div></body>`;

function ensureServer(): Promise<void> {
  if (server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost:${OAUTH_PORT}`);
      const state = url.searchParams.get('state') ?? '';
      const p = pending.get(state);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (!p || !url.pathname.startsWith('/callback/')) {
        res.statusCode = 400;
        return res.end(page('ARK VIDEO', 'This sign-in link expired. Go back to ARK VIDEO and press Connect again.'));
      }
      pending.delete(state);
      clearTimeout(p.timer);
      const err = url.searchParams.get('error_description') ?? url.searchParams.get('error');
      const code = url.searchParams.get('code');
      if (err || !code) {
        p.reject(new Error(err ?? 'No authorization code returned'));
        res.end(page('Not connected', `The platform said: ${(err ?? 'no code').replace(/</g, '&lt;')}`));
      } else {
        p.resolve(code);
        res.end(page('Connected', 'You can close this tab and go back to ARK VIDEO.'));
      }
      if (!pending.size) setTimeout(() => closeServer(), 1000);
    });
    s.on('error', (e) => {
      server = null;
      reject(new Error(`Could not open the sign-in listener on port ${OAUTH_PORT}: ${(e as Error).message}`));
    });
    s.listen(OAUTH_PORT, '127.0.0.1', () => {
      server = s;
      const s6 = http.createServer((req, res) => s.emit('request', req, res));
      s6.on('error', () => (server6 = null)); // no IPv6: fine
      s6.listen(OAUTH_PORT, '::1', () => (server6 = s6));
      resolve();
    });
  });
}
function closeServer() {
  if (pending.size || !server) return;
  server.close();
  server = null;
  server6?.close();
  server6 = null;
}

/** Register a pending sign-in; returns state + PKCE and a promise for the code. */
export async function beginAuth(provider: string) {
  await ensureServer();
  const state = crypto.randomBytes(16).toString('hex');
  const { verifier, challenge } = pkce();
  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(state);
      reject(new Error('Sign-in timed out after 10 minutes'));
      closeServer();
    }, 10 * 60_000);
    pending.set(state, { provider, verifier, resolve, reject, timer });
  });
  return { state, verifier, challenge, code, redirect: redirectUri(provider) };
}

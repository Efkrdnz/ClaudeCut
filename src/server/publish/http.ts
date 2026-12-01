import fs from 'node:fs';

/**
 * Every platform URL goes through here. ARK_PLATFORM_BASE (tests) maps
 * https://<host>/<path> → <base>/<host>/<path> on the fake platform server.
 */
export function u(url: string): string {
  const base = process.env.ARK_PLATFORM_BASE;
  return base ? url.replace(/^https:\/\/([^/]+)/, (_m, host) => `${base.replace(/\/$/, '')}/${host}`) : url;
}

export class PlatformError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

/** JSON request with readable platform errors. */
export async function call<T = any>(url: string, init: RequestInit & { json?: unknown; form?: Record<string, string> } = {}): Promise<{ data: T; res: Response }> {
  const headers: Record<string, string> = { accept: 'application/json', ...((init.headers as Record<string, string>) ?? {}) };
  let body = init.body;
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json; charset=UTF-8';
    body = JSON.stringify(init.json);
  } else if (init.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(init.form).toString();
  }
  const res = await fetch(u(url), { ...init, headers, body }).catch((e: Error) => {
    throw new PlatformError(`Can’t reach ${new URL(url).host}: ${(e as any).cause?.code ?? e.message}. Check your internet connection or firewall.`);
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  const apiErr =
    data?.error?.message ?? // Google, Meta
    (data?.error?.code && data.error.code !== 'ok' ? `${data.error.code}: ${data.error.message ?? ''}` : null) ?? // TikTok
    data?.error_description ??
    (typeof data?.error === 'string' ? data.error : null);
  if (!res.ok || (apiErr && data?.error?.code !== 'ok')) throw new PlatformError(`${new URL(url).host} ${res.status}: ${apiErr ?? String(text).slice(0, 300)}`, res.status);
  return { data, res };
}

export const fileSize = (file: string) => fs.statSync(file).size;

/** Read a byte range of a file, as a fetch body. */
export function readRange(file: string, start: number, length: number): Blob {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return new Blob([buf]);
  } finally {
    fs.closeSync(fd);
  }
}

export const fileBody = (file: string): Blob => new Blob([fs.readFileSync(file)]);

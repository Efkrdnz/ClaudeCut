/**
 * Reading what a video is about from links: a GitHub repo (README, mod metadata, lang names, the code that
 * registers items / blocks / entities / commands), a Modrinth or CurseForge page (description, gallery, and
 * its source repo when it links one), or any web page. Everything is turned into plain text for the planner.
 */
import zlib from 'node:zlib';
import { getSecret } from '../secrets';

export interface Source {
  url: string;
  kind: 'github' | 'modrinth' | 'curseforge' | 'web';
  title: string;
  text: string; // what the planner reads
  images: { url: string; caption?: string }[];
  files?: number; // github: files read
}

const UA = 'ARK-Video-Planner/1.0';
const MAX_SOURCE = 90_000; // characters per source
const MAX_FILE = 9_000;

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const r = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(20_000) });
  return r;
}
async function getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  let r = await get(url, { accept: 'application/json', ...headers });
  // a stale or wrong token: public data still reads without it
  if (r.status === 401 && headers.authorization) {
    const { authorization: _, ...rest } = headers;
    r = await get(url, { accept: 'application/json', ...rest });
  }
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}${r.status === 403 || r.status === 429 ? ' (rate limited or blocked)' : ''}`);
  return (await r.json()) as T;
}

/** HTML → readable text (headings and list items kept as lines). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${'#'.repeat(+n)} `)
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, (_, a) => (a ? `[image: ${a}]` : ''))
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/^ +| +$/gm, '')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}
const imgsIn = (html: string) => [...html.matchAll(/<img[^>]*src="([^"]+)"[^>]*>/gi)].map((m) => ({ url: m[1] })).filter((i) => /^https?:/.test(i.url));

// ── GitHub ──────────────────────────────────────────────────────────────────
const ghHeaders = (): Record<string, string> => {
  const t = getSecret('GITHUB_TOKEN') || process.env.GITHUB_TOKEN;
  return t ? { authorization: `Bearer ${t}` } : {};
};
/** Which files of a mod repo say the most about what it does (higher = read first). */
export function rankRepoFile(p: string): number {
  const f = p.toLowerCase();
  const base = f.split('/').pop()!;
  if (/(^|\/)(build|out|\.gradle|\.idea|run|gradle\/wrapper|node_modules|\.github)\//.test(f)) return -1;
  // test / demo / datagen source sets repeat the real one
  const side = /(^|\/)src\/(?!main\/|client\/)[^/]+\//.test(f) ? 40 : 0;
  return rankBase(f, base) - side;
}
function rankBase(f: string, base: string): number {
  if (/^readme(\.md|\.txt)?$/.test(base)) return f.includes('/') ? 70 : 100;
  if (/(mods\.toml|neoforge\.mods\.toml|fabric\.mod\.json|quilt\.mod\.json|mcmod\.info|plugin\.yml)$/.test(f)) return 95;
  if (/lang\/en_us\.json$/.test(f)) return 90;
  if (/changelog|features|wiki|docs?\/.*\.md$/.test(f) && f.endsWith('.md')) return 75;
  if (/gradle\.properties$/.test(f)) return 60;
  if (!/\.(java|kt|scala|groovy|js|ts|json5?|mcfunction|toml)$/.test(f)) return -1;
  if (/\/(test|tests)\//.test(f)) return -1;
  let s = 20;
  if (/(item|block|entit|mob|command|keybind|key_?mapping|enchant|effect|potion|recipe|biome|dimension|structure|ability|skill|spell|power|weapon|armor|tool|gui|screen|hud|overlay|sound|particle|event|handler|network)/.test(base)) s += 25;
  if (/^(mod|registr|init)|registr|init|setup|main/.test(base)) s += 20;
  if (/(mixin|util|helper|config|data|gen|client\/model|renderer|accessor|codec|packet)/.test(base)) s -= 12;
  if (/\/(datagen|data|mixin)\//.test(f)) s -= 10;
  return s;
}

/** A repo as files: path → size, and a reader for the ones worth reading. */
export interface RepoFiles {
  title: string;
  description: string;
  files: { path: string; size: number }[];
  read: (path: string) => Promise<string | null>;
}

/** What a mod repo is about, as text: overview, file layout, textures, then the most telling files. */
export async function digestRepo(r: RepoFiles): Promise<{ text: string; read: number }> {
  const files = r.files;
  const textures = files.filter((f) => /assets\/[^/]+\/textures\/(item|items|block|blocks|entity|gui)\//i.test(f.path) && f.path.endsWith('.png'));
  const sounds = files.filter((f) => /assets\/[^/]+\/sounds\//i.test(f.path));
  const ranked = files
    .map((f) => ({ ...f, r: rankRepoFile(f.path) - Math.min(15, f.size / 4000) }))
    .filter((f) => f.r > 0 && f.size < 400_000)
    .sort((a, b) => b.r - a.r);
  let text = `# ${r.title}\n${r.description}\n`;
  text += `\n## Files (${files.length})\n${summariseTree(files.map((f) => f.path))}\n`;
  if (textures.length) text += `\n## Textures (${textures.length}): ${textures.slice(0, 120).map((t) => t.path.split('/').slice(-2).join('/').replace(/\.png$/, '')).join(', ')}\n`;
  if (sounds.length) text += `\n## Sound files: ${sounds.length}\n`;
  let read = 0;
  const seen = new Set<string>();
  for (const f of ranked) {
    if (text.length > MAX_SOURCE) break;
    let body = await r.read(f.path);
    if (body == null || seen.has(body)) continue; // the same file in another source set
    seen.add(body);
    if (/\.(java|kt|scala|groovy|js|ts)$/.test(f.path)) body = squeezeCode(body);
    if (/lang\/en_us\.json$/.test(f.path)) body = squeezeLang(body);
    const cap = /lang\//.test(f.path) ? 4000 : /readme/i.test(f.path) && !f.path.includes('/') ? 16000 : MAX_FILE;
    text += `\n## ${f.path}\n${body.slice(0, cap)}${body.length > cap ? '\n…' : ''}\n`;
    read++;
  }
  return { text: text.slice(0, MAX_SOURCE + MAX_FILE), read };
}

/** The files of a .tar.gz (GitHub's archive: one top folder, pax headers). */
export function untar(gz: Buffer): Map<string, Buffer> {
  const buf = zlib.gunzipSync(gz);
  const out = new Map<string, Buffer>();
  let off = 0;
  let longName: string | null = null;
  const str = (a: number, b: number) => buf.toString('utf8', off + a, off + b).replace(/\0.*$/s, '');
  while (off + 512 <= buf.length) {
    if (buf[off] === 0) break;
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(buf[off + 156] || 48);
    const prefix = str(345, 500);
    let name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const body = buf.subarray(off + 512, off + 512 + size);
    if (type === 'x') longName = /(?:^|\n)\d+ path=([^\n]*)/.exec(body.toString('utf8'))?.[1] ?? null;
    else if (type === 'L') longName = body.toString('utf8').replace(/\0.*$/s, '');
    else if (type === '0' || type === '\0' || type === '7') {
      name = name.split('/').slice(1).join('/'); // drop "owner-repo-sha/"
      if (name) out.set(name, Buffer.from(body));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

async function readGithub(url: string): Promise<Source> {
  const m = url.match(/github\.com\/([^/]+)\/([^/#?]+)(?:\/(?:tree|blob)\/([^/#?]+))?/i);
  if (!m) throw new Error('That GitHub link doesn’t name a repository.');
  const [owner, repo] = [m[1], m[2].replace(/\.git$/, '')];
  const ref = m[3] ?? 'HEAD';
  const H = ghHeaders();
  // the archive is one request with no API rate limit; private repos need the API with a token
  let gz: Buffer | null = null;
  for (const [u, h] of [
    [`https://codeload.github.com/${owner}/${repo}/tar.gz/${encodeURIComponent(ref)}`, {}],
    [`https://api.github.com/repos/${owner}/${repo}/tarball/${encodeURIComponent(ref)}`, H],
  ] as const) {
    const r = await get(u, h).catch(() => null);
    if (r?.ok && Number(r.headers.get('content-length') ?? 0) < 150_000_000) {
      gz = Buffer.from(await r.arrayBuffer());
      break;
    }
  }
  if (!gz) throw new Error(`Couldn’t download ${owner}/${repo}. If it’s private, add a GitHub token in Connections.`);
  const all = untar(gz);
  const info = await getJson<{ description: string | null; full_name: string; topics?: string[] }>(`https://api.github.com/repos/${owner}/${repo}`, H).catch(() => null);
  const d = await digestRepo({
    title: info?.full_name ?? `${owner}/${repo}`,
    description: `${info?.description ?? ''}${info?.topics?.length ? `\nTopics: ${info.topics.join(', ')}` : ''}`,
    files: [...all].map(([path, b]) => ({ path, size: b.length })),
    read: async (p) => all.get(p)?.toString('utf8') ?? null,
  });
  return { url, kind: 'github', title: info?.full_name ?? `${owner}/${repo}`, text: d.text, images: [], files: d.read };
}
/** Directory overview: folders with file counts, so the planner sees the shape of the project. */
function summariseTree(paths: string[]): string {
  const dirs = new Map<string, number>();
  for (const p of paths) {
    const d = p.split('/').slice(0, -1).join('/') || '.';
    dirs.set(d, (dirs.get(d) ?? 0) + 1);
  }
  return [...dirs]
    .filter(([d]) => !/(^|\/)(\.gradle|gradle\/wrapper|\.idea|build)(\/|$)/.test(d))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, 80)
    .map(([d, n]) => `${d}/ (${n})`)
    .join('\n');
}
/** Code without license headers, imports and blank lines. */
export function squeezeCode(s: string): string {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (c) => (/\/\*\*/.test(c) && c.length < 600 ? c.replace(/\s*\n\s*\*?/g, ' ') : ''))
    .split('\n')
    .filter((l) => !/^\s*(import|package)\s/.test(l) && l.trim() && !/^\s*\/\/\s*(TODO|FIXME)?\s*$/.test(l))
    .map((l) => l.replace(/\s+$/, '').replace(/^( {4}|\t)+/, (x) => ' '.repeat(Math.min(8, x.length / 2))))
    .join('\n');
}
/** Lang file: just "key: name" lines (item / block / entity names, tooltips, messages). */
export function squeezeLang(s: string): string {
  try {
    const o = JSON.parse(s) as Record<string, string>;
    return Object.entries(o)
      .map(([k, v]) => `${k.replace(/^(item|block|entity|effect|enchantment|itemGroup|key|death|advancements?)\.[^.]+\./, '$1.')}: ${v}`)
      .join('\n');
  } catch {
    return s;
  }
}

// ── Modrinth ────────────────────────────────────────────────────────────────
async function readModrinth(url: string): Promise<{ src: Source; repo: string | null }> {
  const slug = url.match(/modrinth\.com\/(?:mod|plugin|datapack|resourcepack|shader|modpack|project)\/([^/#?]+)/i)?.[1];
  if (!slug) throw new Error('That Modrinth link doesn’t name a project.');
  const p = await getJson<{ title: string; description: string; body: string; categories: string[]; loaders: string[]; game_versions: string[]; downloads: number; source_url: string | null; wiki_url: string | null; gallery: { url: string; title?: string | null; description?: string | null }[] }>(
    `https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}`,
  );
  const vers = p.game_versions.length ? `${p.game_versions[0]}–${p.game_versions[p.game_versions.length - 1]}` : '';
  const text = `# ${p.title}\n${p.description}\nLoaders: ${p.loaders.join(', ')} · Minecraft ${vers} · ${p.categories.join(', ')} · ${p.downloads.toLocaleString('en')} downloads\n\n${p.body}\n${p.gallery.length ? `\n## Gallery\n${p.gallery.map((g) => `• ${g.title ?? ''} ${g.description ?? ''}`.trim()).join('\n')}` : ''}`;
  const repo = p.source_url && /github\.com\/[^/]+\/[^/]+/.test(p.source_url) ? p.source_url : null;
  return { src: { url, kind: 'modrinth', title: p.title, text: text.slice(0, MAX_SOURCE), images: p.gallery.map((g) => ({ url: g.url, caption: g.title ?? g.description ?? undefined })) }, repo };
}

// ── CurseForge (its pages block automated requests; the public CFWidget API mirrors the description) ──
async function readCurseForge(url: string): Promise<{ src: Source; repo: string | null }> {
  const path = url.match(/curseforge\.com\/(minecraft\/[^/]+\/[^/#?]+)/i)?.[1];
  if (!path) throw new Error('That CurseForge link doesn’t name a project.');
  const p = await getJson<{ title: string; summary: string; description: string; game: string; type: string; downloads?: { total?: number }; links?: { source?: string }; categories?: string[]; versions?: Record<string, unknown> }>(`https://api.cfwidget.com/${path}`).catch((e) => {
    throw new Error(`Couldn’t read the CurseForge page (${(e as Error).message}). Paste the mod's description into Notes instead.`);
  });
  const desc = htmlToText(p.description ?? '');
  const repo = p.links?.source && /github\.com/.test(p.links.source) ? p.links.source : (p.description.match(/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/)?.[0] ?? null);
  const text = `# ${p.title}\n${p.summary}\n${p.categories?.length ? `Categories: ${p.categories.join(', ')}\n` : ''}${p.versions ? `Versions: ${Object.keys(p.versions).slice(0, 12).join(', ')}\n` : ''}\n${desc}`;
  return { src: { url, kind: 'curseforge', title: p.title, text: text.slice(0, MAX_SOURCE), images: imgsIn(p.description ?? '') }, repo };
}

async function readWeb(url: string): Promise<Source> {
  const r = await get(url, { accept: 'text/html,text/plain,*/*' });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  const body = await r.text();
  const isHtml = /html/i.test(r.headers.get('content-type') ?? '') || /<html/i.test(body.slice(0, 500));
  const title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? new URL(url).host;
  const desc = body.match(/<meta[^>]+(?:name|property)="(?:og:)?description"[^>]+content="([^"]*)"/i)?.[1] ?? '';
  return { url, kind: 'web', title, text: `# ${title}\n${desc}\n\n${isHtml ? htmlToText(body) : body}`.slice(0, MAX_SOURCE), images: isHtml ? imgsIn(body).slice(0, 20) : [] };
}

/** Read every link (following a mod page's source repo once). Failures become notes, not errors. */
export async function readSources(links: string[], step?: (label: string) => void): Promise<{ sources: Source[]; notes: string[] }> {
  const sources: Source[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const queue = links.map((l) => l.trim()).filter(Boolean);
  const norm = (u: string) => u.toLowerCase().replace(/\.git$|\/$/g, '').replace(/^https?:\/\/(www\.)?/, '');
  while (queue.length) {
    let url = queue.shift()!;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (seen.has(norm(url))) continue;
    seen.add(norm(url));
    const host = new URL(url).host.toLowerCase();
    try {
      step?.(`Reading ${host.replace(/^www\./, '')}`);
      if (host.endsWith('github.com')) sources.push(await readGithub(url));
      else if (host.endsWith('modrinth.com') || host.endsWith('curseforge.com')) {
        const { src, repo } = host.endsWith('modrinth.com') ? await readModrinth(url) : await readCurseForge(url);
        sources.push(src);
        if (repo && !seen.has(norm(repo))) {
          queue.push(repo);
          notes.push(`${src.title} links its source code, so I read that too.`);
        }
      } else sources.push(await readWeb(url));
    } catch (e) {
      notes.push(`${url}: ${(e as Error).message}`);
    }
  }
  return { sources, notes };
}

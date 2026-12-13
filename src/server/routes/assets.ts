import type { FastifyInstance } from 'fastify';
import { decodeMono } from '../media/audio';
import { speechBounds } from '../media/speechBounds';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { config } from '../config';
import { extractFrame, ffmpeg, probeMedia } from '../media/ffmpeg';
import { mediaPath } from '../media/paths';
import { peaks } from '../media/peaks';
import { mediaUrl } from '../swipe/repo';
import type { Asset, AssetKind } from '../../shared/types';
import { startJob } from '../jobs';
import { makeFlowProxy } from '../media/flow';
import { detectKeyColor } from '../media/keycolor';
import { parseCube } from '../../shared/lut';

const KINDS = ['broll', 'screen', 'music', 'sfx', 'image', 'take', 'lut', 'overlay', 'voice'] as const;

export function rowToAsset(r: any): Asset {
  const m = JSON.parse(r.meta_json || '{}');
  return {
    id: r.id,
    kind: r.kind,
    url: mediaUrl(r.path)!,
    name: m.name ?? path.basename(r.path),
    duration: m.duration ?? null,
    width: m.width ?? null,
    height: m.height ?? null,
    hasAudio: m.has_audio ?? false,
    thumb: m.thumb ? mediaUrl(m.thumb) : null,
    note: m.note ?? '',
    builtin: !!m.builtin,
    projectId: r.project_id ?? null,
  };
}

async function describe(file: string, kind: AssetKind) {
  const meta: Record<string, unknown> = {};
  try {
    const p = await probeMedia(file);
    Object.assign(meta, { duration: p.duration || null, width: p.width, height: p.height, has_audio: p.hasAudio });
    if (kind !== 'music' && kind !== 'sfx' && kind !== 'voice' && p.hasVideo) {
      const thumb = `${file}.thumb.jpg`;
      await extractFrame(file, Math.min(1, (p.duration || 0) / 3), thumb, 240);
      meta.thumb = thumb;
    }
  } catch {
    /* unreadable: keep the file, without metadata */
  }
  return meta;
}

/** Add a file that's already in the media folder as an asset of a project (TTS, mic recordings…). */
export async function addAssetFile(dest: string, kind: AssetKind, project: string | null, meta: Record<string, unknown>): Promise<Asset> {
  const id = path.parse(dest).name;
  const m = { ...meta, ...(await describe(dest, kind)) };
  const proj = project && db.prepare('SELECT 1 FROM projects WHERE id=?').get(project) ? project : null;
  db.prepare('INSERT INTO assets (id,path,kind,meta_json,project_id) VALUES (?,?,?,?,?)').run(id, dest, kind, JSON.stringify(m), proj);
  return rowToAsset(db.prepare('SELECT * FROM assets WHERE id=?').get(id));
}

/** Delete an imported file, its thumbnail/waveform and its row. */
export function removeAsset(r: { id: string; path: string }) {
  for (const f of [r.path, `${r.path}.thumb.jpg`, `${r.path}.peaks.json`]) fs.rmSync(f, { force: true });
  db.prepare('DELETE FROM assets WHERE id=?').run(r.id);
}

export async function assetRoutes(app: FastifyInstance) {
  // ?project=<id>: that project's media plus the shared ones (built-ins, older imports)
  app.get<{ Querystring: { kind?: string; project?: string } }>('/api/assets', (req) => {
    const kinds = req.query.kind ? req.query.kind.split(',') : KINDS.filter((k) => k !== 'take');
    const proj = req.query.project ? ' AND (project_id = ? OR project_id IS NULL)' : '';
    const rows = db
      .prepare(`SELECT * FROM assets WHERE kind IN (${kinds.map(() => '?').join(',')})${proj} ORDER BY rowid DESC`)
      .all(...kinds, ...(req.query.project ? [req.query.project] : []));
    return rows.map(rowToAsset);
  });

  // Multipart upload (field "file", optional field "kind"); ?project=<id> files it in that project's media
  app.post<{ Querystring: { project?: string } }>('/api/assets/upload', async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'No file' });
    const ext = path.extname(part.filename).toLowerCase();
    let kind = ((part.fields.kind as any)?.value as AssetKind) || null;
    if (ext === '.cube') kind = 'lut';
    if (!kind || !KINDS.includes(kind)) {
      kind = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'].includes(ext) ? 'music' : ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext) ? 'image' : 'broll';
    }
    const id = nanoid(10);
    const dir = path.join(config.mediaDir, 'assets');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${id}${ext || '.bin'}`);
    await pipeline(part.file, fs.createWriteStream(dest));
    // browser recordings (webm / ogg) carry no length and play badly in exports: make them AAC
    let dest2 = dest;
    if (kind === 'voice' && ['.webm', '.ogg', '.opus', '.wav'].includes(ext)) {
      dest2 = path.join(dir, `${id}.m4a`);
      try {
        // cut the dead air before the first word and after the last (from pressing record / stop)
        const b = await decodeMono(dest, 16000).then((pcm) => speechBounds(pcm, 16000)).catch(() => null);
        const cut = b ? ['-ss', b.start.toFixed(3), '-to', b.end.toFixed(3)] : [];
        await ffmpeg(['-i', dest, ...cut, '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '160k', dest2], 120_000);
        fs.rmSync(dest, { force: true });
      } catch {
        dest2 = dest;
      }
    }
    let lutInfo: Record<string, unknown> = {};
    if (kind === 'lut') {
      // Check it parses before keeping it
      try {
        const l = parseCube(fs.readFileSync(dest, 'utf8'));
        lutInfo = { lut: `${l.kind.toUpperCase()} ${l.size}${l.kind === '3d' ? '³' : ''}`, ...(l.title ? { title: l.title } : {}) };
      } catch (e) {
        fs.rmSync(dest, { force: true });
        return reply.code(400).send({ error: `That .cube file can’t be used: ${(e as Error).message}` });
      }
    }
    const meta: Record<string, unknown> = { name: path.parse(part.filename).name, ...lutInfo, ...(kind === 'lut' ? {} : await describe(dest2, kind)) };
    // a "video" file with no picture is sound
    if (kind === 'broll' && meta.duration && !meta.width) kind = 'music';
    const project = req.query.project && db.prepare('SELECT 1 FROM projects WHERE id=?').get(req.query.project) ? req.query.project : null;
    db.prepare('INSERT INTO assets (id,path,kind,meta_json,project_id) VALUES (?,?,?,?,?)').run(id, dest2, kind, JSON.stringify(meta), project);
    return rowToAsset(db.prepare('SELECT * FROM assets WHERE id=?').get(id));
  });

  app.patch<{ Params: { id: string } }>('/api/assets/:id', (req, reply) => {
    const r = db.prepare('SELECT * FROM assets WHERE id=?').get(req.params.id) as any;
    if (!r) return reply.code(404).send({ error: 'Not found' });
    const b = z.object({ name: z.string().max(120), note: z.string().max(500), kind: z.enum(KINDS) }).partial().parse(req.body);
    const meta = { ...JSON.parse(r.meta_json), ...(b.name != null ? { name: b.name } : {}), ...(b.note != null ? { note: b.note } : {}) };
    db.prepare('UPDATE assets SET meta_json=?, kind=? WHERE id=?').run(JSON.stringify(meta), b.kind ?? r.kind, r.id);
    return rowToAsset(db.prepare('SELECT * FROM assets WHERE id=?').get(r.id));
  });

  app.delete<{ Params: { id: string } }>('/api/assets/:id', (req) => {
    const r = db.prepare('SELECT * FROM assets WHERE id=?').get(req.params.id) as any;
    if (r && !JSON.parse(r.meta_json).builtin && r.kind !== 'take') removeAsset(r);
    return { ok: true };
  });

  // Waveform peaks for any media URL
  // Green / blue screen colour at a moment of a source
  app.get<{ Querystring: { src: string; t?: string } }>('/api/media/keycolor', async (req) => {
    const file = mediaPath(req.query.src);
    return { color: await detectKeyColor(file, Number(req.query.t ?? 0)) };
  });
  // Smooth slow motion: optical-flow proxy of part of a source
  app.post('/api/media/flow', (req) => {
    const b = z.object({ src: z.string().startsWith('/media/'), from: z.number().min(0), to: z.number().positive(), minSpeed: z.number().min(0.02).max(1) }).parse(req.body);
    return { job: startJob('optical-flow', (ctx) => makeFlowProxy(b.src, b.from, b.to, b.minSpeed, ctx)) };
  });
  app.get<{ Querystring: { src: string } }>('/api/media/peaks', async (req, reply) => {
    const file = mediaPath(req.query.src);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'Not found' });
    reply.header('cache-control', 'max-age=3600');
    return peaks(file);
  });

  // A frame of any media URL, for clip thumbnails
  app.get<{ Querystring: { src: string; t?: string } }>('/api/media/frame', async (req, reply) => {
    const file = mediaPath(req.query.src);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'Not found' });
    const still = /\.(png|jpe?g|webp|gif)$/i.test(file);
    const t = still ? 0 : Math.max(0, Number(req.query.t ?? 0) || 0);
    const out = `${file}.f${Math.round(t * 10)}.jpg`;
    if (!fs.existsSync(out)) {
      try {
        await extractFrame(file, t, out, 160);
      } catch {
        /* past the end, unreadable */
      }
      // Past the last frame: fall back to the first one.
      if (!fs.existsSync(out) && t > 0) await extractFrame(file, 0, out, 160).catch(() => {});
    }
    if (!fs.existsSync(out)) return reply.code(404).send({ error: 'No frame' });
    reply.header('content-type', 'image/jpeg').header('cache-control', 'max-age=86400');
    return fs.createReadStream(out);
  });
}

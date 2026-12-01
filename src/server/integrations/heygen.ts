/**
 * HeyGen REST client (API key auth). All endpoint paths live here.
 * Base URL can be overridden with HEYGEN_API_BASE (used by the fake server in tests).
 */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getSecret } from '../secrets';

const base = () => (process.env.HEYGEN_API_BASE || 'https://api.heygen.com').replace(/\/$/, '');
export const heygenConfigured = () => !!getSecret('HEYGEN_API_KEY');

export interface HgAvatar {
  id: string;
  name: string;
  kind: 'avatar' | 'talking_photo'; // studio avatars / digital twins vs photo avatars
  previewImage: string | null;
  previewVideo: string | null;
  gender: string | null;
}
export interface HgVoice {
  id: string;
  name: string;
  language: string;
  gender: string | null;
  preview: string | null;
  supportPause: boolean;
}

async function hg<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = getSecret('HEYGEN_API_KEY');
  if (!key) throw new Error('HeyGen is not connected. Add your API key (HeyGen → Settings → API).');
  const res = await fetch(base() + path, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(60_000),
    headers: { 'X-Api-Key': key, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  }).catch((e: Error) => {
    throw new Error(`Can’t reach HeyGen (${new URL(base()).host}): ${(e as any).cause?.code ?? e.message}. Check your internet connection or firewall.`);
  });
  const text = await res.text();
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  const msg = j?.error?.message ?? (typeof j?.error === 'string' ? j.error : null) ?? j?.message;
  if (!res.ok || (j?.error && j.error !== null && msg)) throw new Error(`HeyGen ${res.status}: ${msg ?? text.slice(0, 200)}`);
  return (j?.data ?? j) as T;
}

let avatarCache: { at: number; list: HgAvatar[] } | null = null;
export async function listAvatars(refresh = false): Promise<HgAvatar[]> {
  if (!refresh && avatarCache && Date.now() - avatarCache.at < 10 * 60_000) return avatarCache.list;
  const d = await hg<any>('/v2/avatars');
  const list: HgAvatar[] = [
    // Photo avatars first: they are almost always the user's own.
    ...(d.talking_photos ?? []).map((t: any) => ({
      id: t.talking_photo_id ?? t.id,
      name: t.talking_photo_name ?? t.name ?? 'Photo avatar',
      kind: 'talking_photo' as const,
      previewImage: t.preview_image_url ?? null,
      previewVideo: null,
      gender: null,
    })),
    ...(d.avatars ?? []).map((a: any) => ({
      id: a.avatar_id ?? a.id,
      name: a.avatar_name ?? a.name ?? 'Avatar',
      kind: 'avatar' as const,
      previewImage: a.preview_image_url ?? null,
      previewVideo: a.preview_video_url ?? null,
      gender: a.gender ?? null,
    })),
  ].filter((a) => a.id);
  avatarCache = { at: Date.now(), list };
  return list;
}

let voiceCache: { at: number; list: HgVoice[] } | null = null;
export async function listVoices(refresh = false): Promise<HgVoice[]> {
  if (!refresh && voiceCache && Date.now() - voiceCache.at < 10 * 60_000) return voiceCache.list;
  const d = await hg<any>('/v2/voices');
  const list: HgVoice[] = (d.voices ?? []).map((v: any) => ({
    id: v.voice_id ?? v.id,
    name: v.name ?? v.display_name ?? 'Voice',
    language: v.language ?? v.locale ?? '',
    gender: v.gender ?? null,
    preview: v.preview_audio ?? v.preview_audio_url ?? null,
    supportPause: v.support_pause !== false,
  }));
  voiceCache = { at: Date.now(), list };
  return list;
}

export async function remainingQuota(): Promise<number | null> {
  const d = await hg<any>('/v2/user/remaining_quota');
  const q = d?.remaining_quota ?? d?.quota;
  return typeof q === 'number' ? q : null;
}

export interface GenerateInput {
  avatarId: string;
  kind: HgAvatar['kind'];
  voiceId: string;
  text: string;
  speed: number; // 0.5..1.5
  background: string; // #rrggbb
  title: string;
}

export async function generateVideo(g: GenerateInput): Promise<string> {
  const character =
    g.kind === 'talking_photo' ? { type: 'talking_photo', talking_photo_id: g.avatarId } : { type: 'avatar', avatar_id: g.avatarId, avatar_style: 'normal' };
  const d = await hg<any>('/v2/video/generate', {
    method: 'POST',
    body: JSON.stringify({
      title: g.title.slice(0, 100),
      caption: false,
      dimension: { width: 1080, height: 1920 },
      video_inputs: [
        {
          character,
          voice: { type: 'text', input_text: g.text, voice_id: g.voiceId, speed: g.speed },
          background: { type: 'color', value: g.background },
        },
      ],
    }),
  });
  const id = d?.video_id ?? d?.id;
  if (!id) throw new Error('HeyGen did not return a video id');
  return id;
}

export interface HgStatus {
  status: 'pending' | 'waiting' | 'processing' | 'completed' | 'failed' | string;
  videoUrl: string | null;
  duration: number | null;
  error: string | null;
}
export async function videoStatus(videoId: string): Promise<HgStatus> {
  const d = await hg<any>(`/v1/video_status.get?video_id=${encodeURIComponent(videoId)}`);
  const err = d?.error ? (typeof d.error === 'string' ? d.error : d.error.message ?? d.error.detail ?? JSON.stringify(d.error)) : null;
  return { status: d?.status ?? 'unknown', videoUrl: d?.video_url ?? null, duration: d?.duration ?? null, error: err };
}

export async function download(url: string, dest: string) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(dest));
}

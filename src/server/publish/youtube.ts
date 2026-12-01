/** YouTube Data API v3: OAuth (desktop client, PKCE), resumable upload, native scheduling. */
import fs from 'node:fs';
import { getSecret } from '../secrets';
import { call, fileBody, fileSize, readRange, u } from './http';
import type { PlatformAdapter, ProviderAdapter, StoredConnection, TokenBundle } from './types';

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

export const googleProvider: ProviderAdapter = {
  provider: 'google',
  platforms: ['youtube'],
  credentials: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
  guide: [
    'console.cloud.google.com → create a project → APIs & Services → Library → enable “YouTube Data API v3”.',
    'OAuth consent screen → External → add yourself as a test user (no review needed for your own channel).',
    'Credentials → Create credentials → OAuth client ID → Application type “Desktop app”.',
    'Copy the Client ID and Client secret here. Desktop clients accept the loopback redirect automatically.',
  ],
  authorizeUrl: ({ clientId, redirect, state, challenge }) =>
    u('https://accounts.google.com/o/oauth2/v2/auth') +
    '?' +
    new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
  async exchange({ clientId, clientSecret, code, redirect, verifier }) {
    const { data: t } = await call('https://oauth2.googleapis.com/token', {
      method: 'POST',
      form: { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier },
    });
    const token: TokenBundle = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in ?? 3600) * 1000 };
    const { data: ch } = await call('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { authorization: `Bearer ${token.access_token}` } });
    const channels = ch.items ?? [];
    if (!channels.length) throw new Error('That Google account has no YouTube channel');
    return channels.map((c: any) => ({ platform: 'youtube' as const, account: c.snippet?.title ?? 'YouTube channel', account_id: c.id, token, meta: { scopes: SCOPES } }));
  },
};

async function refresh(c: StoredConnection): Promise<TokenBundle> {
  if (c.token.expires_at && c.token.expires_at - Date.now() > 120_000) return c.token;
  if (!c.token.refresh_token) throw new Error('YouTube sign-in expired. Reconnect the channel.');
  const { data: t } = await call('https://oauth2.googleapis.com/token', {
    method: 'POST',
    form: {
      client_id: getSecret('YOUTUBE_CLIENT_ID'),
      client_secret: getSecret('YOUTUBE_CLIENT_SECRET'),
      refresh_token: c.token.refresh_token,
      grant_type: 'refresh_token',
    },
  });
  return { ...c.token, access_token: t.access_token, expires_at: Date.now() + (t.expires_in ?? 3600) * 1000 };
}

export const youtube: PlatformAdapter = {
  platform: 'youtube',
  nativeSchedule: true,
  fresh: refresh,
  async publish(c, p, progress) {
    const token = await refresh(c);
    const auth = { authorization: `Bearer ${token.access_token}` };
    const size = fileSize(p.file);
    const privacy = p.scheduledAt ? 'private' : p.options.privacy === 'unlisted' || p.options.privacy === 'private' ? p.options.privacy : 'public';
    let title = (p.title || p.caption.split('\n')[0] || 'New Short').slice(0, 100);
    if (!/#shorts/i.test(title + p.caption) && title.length <= 92) title += ' #Shorts';
    const meta = {
      snippet: { title, description: p.caption.slice(0, 5000), tags: (p.caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((h) => h.slice(1)).slice(0, 15), categoryId: '22' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false, ...(p.scheduledAt ? { publishAt: p.scheduledAt.toISOString() } : {}) },
    };
    const { res } = await call('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: { ...auth, 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(size) },
      json: meta,
    });
    const session = res.headers.get('location');
    if (!session) throw new Error('YouTube did not return an upload session');
    // Upload in 8 MB chunks (multiples of 256 KiB) so progress is visible and a blip can resume.
    const CHUNK = 8 * 1024 * 1024;
    let offset = 0;
    let video: any = null;
    while (offset < size) {
      const len = Math.min(CHUNK, size - offset);
      const r = await fetch(session.startsWith('http') ? session : u(session), {
        method: 'PUT',
        headers: { ...auth, 'content-length': String(len), 'content-range': `bytes ${offset}-${offset + len - 1}/${size}` },
        body: readRange(p.file, offset, len),
      });
      if (r.status === 308) {
        const range = r.headers.get('range');
        offset = range ? Number(range.split('-')[1]) + 1 : offset + len;
      } else if (r.ok) {
        video = await r.json();
        offset = size;
      } else throw new Error(`YouTube upload failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
      progress(offset / size);
    }
    if (!video?.id) throw new Error('YouTube did not return a video id');
    if (p.coverJpg && fs.existsSync(p.coverJpg)) {
      // Custom thumbnails need a verified channel; a refusal here doesn't fail the post.
      await fetch(u(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${video.id}`), {
        method: 'POST',
        headers: { ...auth, 'content-type': 'image/jpeg' },
        body: fileBody(p.coverJpg),
      }).catch(() => {});
    }
    return { externalId: video.id, url: `https://youtube.com/shorts/${video.id}`, status: p.scheduledAt ? 'scheduled' : 'published' };
  },
};

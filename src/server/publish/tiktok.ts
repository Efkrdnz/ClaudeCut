/**
 * TikTok Content Posting API (Direct Post): OAuth v2 with PKCE, creator info, chunked upload.
 * Until TikTok audits the app, posts are restricted to private (SELF_ONLY).
 */
import { getSecret } from '../secrets';
import { call, fileSize, readRange, u } from './http';
import type { PlatformAdapter, ProviderAdapter, StoredConnection, TokenBundle } from './types';

const API = 'https://open.tiktokapis.com';
const SCOPES = ['user.info.basic', 'video.publish', 'video.upload'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL = Number(process.env.ARK_PUBLISH_POLL_MS ?? 5000);

export const tiktokProvider: ProviderAdapter = {
  provider: 'tiktok',
  platforms: ['tiktok'],
  credentials: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
  guide: [
    'developers.tiktok.com → Manage apps → Connect an app → add products “Login Kit” and “Content Posting API” (enable Direct Post).',
    'Login Kit → Redirect URI: add the redirect URI shown below. Scopes: user.info.basic, video.publish, video.upload.',
    'Add your TikTok account as a target user (Sandbox), then copy Client key and Client secret here.',
    'Until TikTok audits the app, every post is private (only you can see it). After the audit, public posting unlocks.',
  ],
  authorizeUrl: ({ clientId, redirect, state, challenge }) =>
    u('https://www.tiktok.com/v2/auth/authorize/') +
    '?' +
    new URLSearchParams({ client_key: clientId, scope: SCOPES.join(','), response_type: 'code', redirect_uri: redirect, state, code_challenge: challenge, code_challenge_method: 'S256' }),
  async exchange({ clientId, clientSecret, code, redirect, verifier }) {
    const { data: t } = await call(`${API}/v2/oauth/token/`, {
      method: 'POST',
      form: { client_key: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirect, code_verifier: verifier },
    });
    const token: TokenBundle = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in ?? 86400) * 1000, open_id: t.open_id };
    const info = await creatorInfo(token.access_token);
    return [{ platform: 'tiktok', account: info.creator_username ? `@${info.creator_username}` : info.creator_nickname ?? 'TikTok', account_id: t.open_id, token, meta: { scopes: SCOPES } }];
  },
};

async function creatorInfo(accessToken: string) {
  const { data } = await call(`${API}/v2/post/publish/creator_info/query/`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}` }, json: {} });
  return data.data ?? {};
}

async function refresh(c: StoredConnection): Promise<TokenBundle> {
  if (c.token.expires_at && c.token.expires_at - Date.now() > 120_000) return c.token;
  if (!c.token.refresh_token) throw new Error('TikTok sign-in expired. Reconnect the account.');
  const { data: t } = await call(`${API}/v2/oauth/token/`, {
    method: 'POST',
    form: { client_key: getSecret('TIKTOK_CLIENT_KEY'), client_secret: getSecret('TIKTOK_CLIENT_SECRET'), grant_type: 'refresh_token', refresh_token: c.token.refresh_token },
  });
  return { ...c.token, access_token: t.access_token, refresh_token: t.refresh_token ?? c.token.refresh_token, expires_at: Date.now() + (t.expires_in ?? 86400) * 1000 };
}

export const tiktok: PlatformAdapter = {
  platform: 'tiktok',
  nativeSchedule: false,
  fresh: refresh,
  async publish(c, p, progress) {
    const token = await refresh(c);
    const auth = { authorization: `Bearer ${token.access_token}` };
    const info = await creatorInfo(token.access_token);
    const allowed: string[] = info.privacy_level_options ?? ['SELF_ONLY'];
    const wanted = p.options.privacy && allowed.includes(p.options.privacy) ? p.options.privacy : allowed.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : allowed[0];
    const size = fileSize(p.file);
    // Chunks between 5 MB and 64 MB; a file up to 64 MB goes as one chunk.
    const chunk = size <= 64 * 1024 * 1024 ? size : 10 * 1024 * 1024;
    const count = size <= 64 * 1024 * 1024 ? 1 : Math.floor(size / chunk);
    const { data: init } = await call(`${API}/v2/post/publish/video/init/`, {
      method: 'POST',
      headers: auth,
      json: {
        post_info: {
          title: p.caption.slice(0, 2200),
          privacy_level: wanted,
          disable_comment: p.options.allowComments === false,
          disable_duet: p.options.allowDuet === false,
          disable_stitch: p.options.allowStitch === false,
          ...(p.options.coverMs != null ? { video_cover_timestamp_ms: Math.round(p.options.coverMs) } : {}),
        },
        source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count },
      },
    });
    const publishId = init.data?.publish_id;
    const uploadUrl = init.data?.upload_url;
    if (!publishId || !uploadUrl) throw new Error('TikTok did not return an upload URL');
    for (let i = 0; i < count; i++) {
      const start = i * chunk;
      const end = i === count - 1 ? size : start + chunk; // last chunk takes the remainder
      const r = await fetch(u(uploadUrl), {
        method: 'PUT',
        headers: { 'content-type': 'video/mp4', 'content-length': String(end - start), 'content-range': `bytes ${start}-${end - 1}/${size}` },
        body: readRange(p.file, start, end - start),
      });
      if (!r.ok) throw new Error(`TikTok upload failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
      progress((0.8 * end) / size);
    }
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const { data: st } = await call(`${API}/v2/post/publish/status/fetch/`, { method: 'POST', headers: auth, json: { publish_id: publishId } });
      const s = st.data?.status;
      if (s === 'PUBLISH_COMPLETE') {
        const id = st.data?.publicaly_available_post_id?.[0] ?? st.data?.publicly_available_post_id?.[0];
        return { externalId: String(id ?? publishId), url: id ? `https://www.tiktok.com/video/${id}` : null, status: 'published' };
      }
      if (s === 'FAILED') throw new Error(`TikTok rejected the post: ${st.data?.fail_reason ?? 'unknown reason'}`);
      if (Date.now() > deadline) return { externalId: publishId, url: null, status: 'processing' };
      progress(0.9);
      await sleep(POLL);
    }
  },
};

export { creatorInfo };

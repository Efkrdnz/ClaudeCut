/**
 * Meta Graph API: one Facebook login → Facebook Page Reels + Instagram Reels (IG Business/Creator
 * account linked to the Page). Resumable upload via rupload, then publish.
 */
import { call, fileBody, fileSize, u } from './http';
import type { NewConnection, PlatformAdapter, ProviderAdapter, StoredConnection, TokenBundle } from './types';

const V = process.env.META_GRAPH_VERSION ?? 'v21.0';
const G = `https://graph.facebook.com/${V}`;
const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'business_management'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL = Number(process.env.ARK_PUBLISH_POLL_MS ?? 5000);

/** User token → one connection per Page (Facebook) and per linked IG account (Instagram). */
export async function metaConnectionsFromUserToken(userToken: string): Promise<NewConnection[]> {
  const { data } = await call(`${G}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100&access_token=${encodeURIComponent(userToken)}`);
  const out: NewConnection[] = [];
  for (const p of data.data ?? []) {
    const token: TokenBundle = { access_token: p.access_token }; // Page tokens from a long-lived user token don't expire
    out.push({ platform: 'facebook', account: p.name, account_id: p.id, token, meta: { scopes: SCOPES } });
    const ig = p.instagram_business_account;
    if (ig?.id) out.push({ platform: 'instagram', account: ig.username ? `@${ig.username}` : p.name, account_id: ig.id, token, meta: { page_id: p.id, page_name: p.name } });
  }
  if (!out.length) throw new Error('No Facebook Pages found for this login. Instagram publishing needs a Business/Creator account linked to a Page.');
  return out;
}

export const metaProvider: ProviderAdapter = {
  provider: 'meta',
  platforms: ['instagram', 'facebook'],
  credentials: ['META_APP_ID', 'META_APP_SECRET'],
  guide: [
    'Your Instagram must be a Business or Creator account linked to a Facebook Page.',
    'developers.facebook.com → Create app → type “Business” → add “Facebook Login for Business” and “Instagram Graph API”.',
    'Facebook Login → Settings → Valid OAuth Redirect URIs: add the redirect URI shown below.',
    'Copy App ID and App secret here. In Development mode it works for accounts with a role on the app (you); publishing for anyone else needs App Review of instagram_content_publish / pages_manage_posts.',
  ],
  authorizeUrl: ({ clientId, redirect, state }) =>
    u(`https://www.facebook.com/${V}/dialog/oauth`) + '?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state, scope: SCOPES.join(','), response_type: 'code' }),
  async exchange({ clientId, clientSecret, code, redirect }) {
    const { data: short } = await call(
      `${G}/oauth/access_token?` + new URLSearchParams({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, code }),
    );
    const { data: long } = await call(
      `${G}/oauth/access_token?` + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: clientId, client_secret: clientSecret, fb_exchange_token: short.access_token }),
    );
    return metaConnectionsFromUserToken(long.access_token ?? short.access_token);
  },
};

async function rupload(uploadUrl: string, token: string, file: string) {
  const size = fileSize(file);
  const r = await fetch(u(uploadUrl), {
    method: 'POST',
    headers: { authorization: `OAuth ${token}`, offset: '0', file_size: String(size), 'content-type': 'application/octet-stream' },
    body: fileBody(file),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j?.success === false) throw new Error(`Upload to Meta failed (${r.status}): ${j?.debug_info?.message ?? j?.error?.message ?? 'unknown error'}`);
}

export const instagram: PlatformAdapter = {
  platform: 'instagram',
  nativeSchedule: false, // the Graph API can't schedule Reels; ARK posts at the scheduled time
  fresh: async (c) => c.token,
  async publish(c: StoredConnection, p, progress) {
    const t = c.token.access_token;
    const q = new URLSearchParams({ media_type: 'REELS', upload_type: 'resumable', caption: p.caption.slice(0, 2200), share_to_feed: String(p.options.shareToFeed !== false), access_token: t });
    if (p.options.coverMs != null) q.set('thumb_offset', String(Math.round(p.options.coverMs)));
    const { data: container } = await call(`${G}/${c.account_id}/media?${q}`, { method: 'POST' });
    if (!container.id || !container.uri) throw new Error('Instagram did not return an upload container');
    progress(0.1);
    await rupload(container.uri, t, p.file);
    progress(0.6);
    // Wait for Instagram to process the video (usually under a minute).
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const { data: st } = await call(`${G}/${container.id}?fields=status_code,status&access_token=${encodeURIComponent(t)}`);
      if (st.status_code === 'FINISHED') break;
      if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error(`Instagram could not process the video: ${st.status ?? st.status_code}`);
      if (Date.now() > deadline) throw new Error('Instagram is still processing after 15 minutes');
      await sleep(POLL);
    }
    progress(0.9);
    const { data: pub } = await call(`${G}/${c.account_id}/media_publish?creation_id=${container.id}&access_token=${encodeURIComponent(t)}`, { method: 'POST' });
    let url: string | null = null;
    try {
      url = (await call(`${G}/${pub.id}?fields=permalink&access_token=${encodeURIComponent(t)}`)).data.permalink ?? null;
    } catch {
      /* link is optional */
    }
    return { externalId: pub.id, url, status: 'published' };
  },
};

export const facebook: PlatformAdapter = {
  platform: 'facebook',
  nativeSchedule: true,
  fresh: async (c) => c.token,
  async publish(c: StoredConnection, p, progress) {
    const t = c.token.access_token;
    const { data: start } = await call(`${G}/${c.account_id}/video_reels?upload_phase=start&access_token=${encodeURIComponent(t)}`, { method: 'POST' });
    if (!start.video_id || !start.upload_url) throw new Error('Facebook did not return an upload session');
    progress(0.1);
    await rupload(start.upload_url, t, p.file);
    progress(0.8);
    const q = new URLSearchParams({ upload_phase: 'finish', video_id: start.video_id, description: p.caption.slice(0, 2200), access_token: t });
    if (p.scheduledAt) {
      q.set('video_state', 'SCHEDULED');
      q.set('scheduled_publish_time', String(Math.floor(p.scheduledAt.getTime() / 1000)));
    } else q.set('video_state', 'PUBLISHED');
    await call(`${G}/${c.account_id}/video_reels?${q}`, { method: 'POST' });
    return { externalId: start.video_id, url: `https://www.facebook.com/reel/${start.video_id}`, status: p.scheduledAt ? 'scheduled' : 'published' };
  },
};

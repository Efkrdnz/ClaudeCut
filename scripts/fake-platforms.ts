// Test stand-in for YouTube / Meta (Instagram + Facebook) / TikTok APIs, including OAuth screens.
// Run: npx tsx scripts/fake-platforms.ts, then start the app with ARK_PLATFORM_BASE=http://127.0.0.1:5299
// Paths are "/<real host>/<real path>". GET /_log lists what the app sent.
import Fastify from 'fastify';

const app = Fastify({ bodyLimit: 512 * 1024 * 1024 });
app.addContentTypeParser('*', { parseAs: 'buffer' }, (_r, body, done) => done(null, body));
app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));

const log: any[] = [];
const BASE = 'http://127.0.0.1:5299';
let igPolls = 0;
const yt: Record<string, { size: number; got: number; meta: any }> = {};

const redirectBack = (q: any, reply: any) => reply.redirect(`${q.redirect_uri}?code=fake_code_${Date.now()}&state=${q.state}`);

app.get('/_log', () => log);

app.all('/*', async (req: any, reply) => {
  const url = new URL(req.url, BASE);
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  const body = req.body;
  const size = Buffer.isBuffer(body) ? body.length : undefined;
  log.push({ method: req.method, path: p, query: q, json: Buffer.isBuffer(body) ? undefined : body, bytes: size, headers: { range: req.headers['content-range'], offset: req.headers.offset, file_size: req.headers.file_size, auth: req.headers.authorization ? 'yes' : 'no' } });

  // ── Google / YouTube
  if (p === '/accounts.google.com/o/oauth2/v2/auth') return redirectBack(q, reply);
  if (p === '/oauth2.googleapis.com/token') return { access_token: 'ya29.fake', refresh_token: body?.refresh_token ?? 'refresh.fake', expires_in: 3600 };
  if (p === '/www.googleapis.com/youtube/v3/channels') return { items: [{ id: 'UCfake123', snippet: { title: 'Studio North' } }] };
  if (p === '/www.googleapis.com/upload/youtube/v3/videos') {
    const id = `s${Object.keys(yt).length + 1}`;
    yt[id] = { size: Number(req.headers['x-upload-content-length']), got: 0, meta: body };
    return reply.header('location', `${BASE}/yt-upload/${id}`).send({});
  }
  if (p.startsWith('/yt-upload/')) {
    const s = yt[p.split('/').pop()!];
    s.got += size ?? 0;
    if (s.got < s.size) return reply.code(308).header('range', `bytes=0-${s.got - 1}`).send('');
    return { id: 'ytVideo42', snippet: s.meta?.snippet, status: s.meta?.status };
  }
  if (p === '/www.googleapis.com/upload/youtube/v3/thumbnails/set') return { items: [] };

  // ── Meta
  if (p.endsWith('/dialog/oauth') && p.startsWith('/www.facebook.com/')) return redirectBack(q, reply);
  if (p.endsWith('/oauth/access_token')) return { access_token: q.grant_type ? 'EAAlong' : 'EAAshort', token_type: 'bearer' };
  if (p.endsWith('/me/accounts')) return { data: [{ id: 'page77', name: 'Studio North', access_token: 'pagetoken', instagram_business_account: { id: 'ig88', username: 'studionorth' } }] };
  if (p.endsWith('/ig88/media') && req.method === 'POST') {
    if (q.media_type !== 'REELS' || q.upload_type !== 'resumable') return reply.code(400).send({ error: { message: 'expected REELS resumable' } });
    return { id: 'container1', uri: 'https://rupload.facebook.com/ig-api-upload/v21.0/container1' };
  }
  if (p.startsWith('/rupload.facebook.com/')) {
    if (Number(req.headers.file_size) !== size || req.headers.offset !== '0') return reply.code(400).send({ debug_info: { message: 'size/offset mismatch' } });
    return { success: true };
  }
  if (p.endsWith('/container1')) return { status_code: igPolls++ < 1 ? 'IN_PROGRESS' : 'FINISHED' };
  if (p.endsWith('/ig88/media_publish')) return { id: 'igMedia9' };
  if (p.endsWith('/igMedia9')) return { permalink: 'https://www.instagram.com/reel/FAKE123/' };
  if (p.endsWith('/page77/video_reels')) {
    if (q.upload_phase === 'start') return { video_id: 'fbReel5', upload_url: 'https://rupload.facebook.com/video-upload/v21.0/fbReel5' };
    if (q.upload_phase === 'finish') return { success: true };
  }

  // ── TikTok
  if (p === '/www.tiktok.com/v2/auth/authorize/') return redirectBack(q, reply);
  if (p === '/open.tiktokapis.com/v2/oauth/token/') return { access_token: 'act.fake', refresh_token: 'rft.fake', open_id: 'ttOpen1', expires_in: 86400 };
  if (p === '/open.tiktokapis.com/v2/post/publish/creator_info/query/')
    return { data: { creator_username: 'studionorth', creator_nickname: 'Studio North', privacy_level_options: ['SELF_ONLY'] }, error: { code: 'ok', message: '' } };
  if (p === '/open.tiktokapis.com/v2/post/publish/video/init/') {
    if (body?.source_info?.source !== 'FILE_UPLOAD') return reply.code(400).send({ error: { code: 'invalid_params', message: 'source' } });
    return { data: { publish_id: 'v_pub_1', upload_url: 'https://open-upload.tiktokapis.com/video/?upload_id=1' }, error: { code: 'ok', message: '' } };
  }
  if (p === '/open-upload.tiktokapis.com/video/') return reply.code(201).send('');
  if (p === '/open.tiktokapis.com/v2/post/publish/status/fetch/') return { data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [7300000001] }, error: { code: 'ok', message: '' } };

  return reply.code(404).send({ error: { message: `fake: no route ${req.method} ${p}` } });
});

app.listen({ port: 5299, host: '127.0.0.1' }).then(() => console.log('fake platforms on :5299'));

// Dev/test stand-in for the HeyGen API: same endpoints the app uses, renders a placeholder
// 1080×1920 video whose length follows the submitted text. No credits, no network.
// Usage: npx tsx scripts/fake-heygen.ts  (then run the app with HEYGEN_API_BASE=http://127.0.0.1:5199 HEYGEN_API_KEY=test)
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-heygen-'));
const app = Fastify();
const jobs = new Map<string, { polls: number; file: string; duration: number; body: any; done: boolean; failed: boolean }>();
const auth = (req: any, reply: any) => {
  if (req.headers['x-api-key'] !== (process.env.FAKE_HEYGEN_KEY ?? 'test')) {
    reply.code(401).send({ error: { code: 'unauthorized', message: 'Invalid API key' } });
    return false;
  }
  return true;
};

app.get('/v2/avatars', (req, reply) => {
  if (!auth(req, reply)) return;
  return {
    error: null,
    data: {
      avatars: [{ avatar_id: 'studio_anna', avatar_name: 'Anna (studio)', gender: 'female', preview_image_url: null, preview_video_url: null }],
      talking_photos: [{ talking_photo_id: 'photo_me', talking_photo_name: 'My photo avatar', preview_image_url: null }],
    },
  };
});
app.get('/v2/voices', (req, reply) => {
  if (!auth(req, reply)) return;
  return { error: null, data: { voices: [{ voice_id: 'voice_en', name: 'Narrator', language: 'English', gender: 'male', preview_audio: null, support_pause: true }] } };
});
app.get('/v2/user/remaining_quota', (req, reply) => auth(req, reply) && { error: null, data: { remaining_quota: 10440 } });
app.post('/v2/video/generate', (req: any, reply) => {
  if (!auth(req, reply)) return;
  const b = req.body;
  const vi = b?.video_inputs?.[0];
  if (!vi?.voice?.input_text || !vi?.character || b?.dimension?.height !== 1920) return reply.code(400).send({ error: { message: 'bad request shape' } });
  const text: string = vi.voice.input_text;
  const pauses = [...text.matchAll(/<break time="([\d.]+)s"\/>/g)].reduce((a, m) => a + Number(m[1]), 0);
  const words = text.replace(/<break[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
  const duration = Math.round((words / (2.6 * (vi.voice.speed ?? 1)) + pauses + 0.5) * 100) / 100;
  const id = `vid_${jobs.size + 1}`;
  const file = path.join(dir, `${id}.mp4`);
  // Like HeyGen: answer immediately, render in the background.
  const job = { polls: 0, file, duration, body: b, done: false, failed: false };
  jobs.set(id, job);
  const p = spawn(ffmpegPath as unknown as string, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=1080x1920:r=25:d=${duration}`, '-f', 'lavfi', '-i', `sine=f=180:d=${duration}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
  p.on('close', (code) => (code === 0 ? (job.done = true) : (job.failed = true)));
  return { error: null, data: { video_id: id } };
});
app.get('/v1/video_status.get', (req: any, reply) => {
  if (!auth(req, reply)) return;
  const j = jobs.get(req.query.video_id);
  if (!j) return reply.code(404).send({ code: 404, message: 'video not found' });
  j.polls++;
  if (j.failed) return { code: 100, data: { status: 'failed', video_url: null, error: { message: 'render failed' } } };
  if (j.polls < 2 || !j.done) return { code: 100, data: { status: 'processing', video_url: null, error: null } };
  return { code: 100, data: { status: 'completed', video_url: `http://127.0.0.1:5199/files/${req.query.video_id}.mp4`, duration: j.duration, error: null } };
});
app.get('/files/:f', (req: any, reply) => reply.type('video/mp4').send(fs.createReadStream(path.join(dir, path.basename(req.params.f)))));
app.get('/_debug/last', () => [...jobs.values()].pop()?.body ?? null);

app.listen({ port: 5199, host: '127.0.0.1' }).then(() => console.log('fake HeyGen on :5199'));

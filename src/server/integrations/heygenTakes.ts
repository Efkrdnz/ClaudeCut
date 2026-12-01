import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { db } from '../db';
import { probe } from '../media/ffmpeg';
import { processTake, takeDir, type StoredFile } from '../studio/takes';
import { getScript } from '../scripts/repo';
import { parseSections } from '../../shared/script';
import { DEFAULT_MIXER } from '../../shared/audio';
import type { TakeMarker } from '../../shared/types';
import { download, generateVideo, listAvatars, listVoices, videoStatus, type HgAvatar } from './heygen';

export interface SpeechPlan {
  text: string;
  shots: { shot: number | null; words: number; pause: number }[];
}

/** Script → the text HeyGen speaks. Silent shots become pauses so the format's beats survive. */
export function scriptToSpeech(body: string, plan: { index: number; duration: number; word_budget: number }[] | null, supportPause: boolean): SpeechPlan {
  const planBy = new Map((plan ?? []).map((p) => [p.index, p]));
  const parts: string[] = [];
  const shots: SpeechPlan['shots'] = [];
  for (const s of parseSections(body)) {
    const spoken = s.text
      .split(/\r?\n/)
      .filter((l) => !/^\s*>/.test(l))
      .join(' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const p = s.shotIndex != null ? planBy.get(s.shotIndex) : undefined;
    if (spoken) {
      parts.push(spoken);
      shots.push({ shot: s.shotIndex, words: s.words, pause: 0 });
    } else if (p && supportPause) {
      const sec = Math.min(10, Math.max(0.5, p.duration));
      parts.push(`<break time="${sec.toFixed(1)}s"/>`);
      shots.push({ shot: s.shotIndex, words: 0, pause: sec });
    }
  }
  return { text: parts.join(' ').slice(0, 5000), shots };
}

/** Where each shot probably starts, from word counts and pauses (used when there's no transcriber). */
export function estimateMarkers(sp: SpeechPlan, duration: number): TakeMarker[] {
  const words = sp.shots.reduce((a, s) => a + s.words, 0);
  const pauses = sp.shots.reduce((a, s) => a + s.pause, 0);
  const lead = 0.25;
  const perWord = words ? Math.max(0.12, (duration - pauses - lead) / words) : 0;
  const out: TakeMarker[] = [];
  let t = lead;
  for (const s of sp.shots) {
    if (s.shot != null) out.push({ t: Math.round(t * 1000) / 1000, kind: 'shot', shot: s.shot, label: 'heygen estimate' });
    t += s.words * perWord + s.pause;
  }
  return out;
}

export interface HeygenRequest {
  sessionId: string;
  avatarId: string;
  voiceId: string;
  speed: number;
  background: string;
}

export async function startHeygenTake(r: HeygenRequest) {
  const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(r.sessionId) as any;
  if (!session) throw new Error('Session not found');
  const script = getScript(session.script_id);
  if (!script) throw new Error('The session’s script was deleted');
  const [avatars, voices] = await Promise.all([listAvatars(), listVoices()]);
  const avatar: HgAvatar | undefined = avatars.find((a) => a.id === r.avatarId);
  if (!avatar) throw new Error('That avatar is not in your HeyGen account');
  const voice = voices.find((v) => v.id === r.voiceId);
  const sp = scriptToSpeech(script.body, script.shot_list, voice?.supportPause ?? true);
  if (!sp.text.replace(/<break[^>]*>/g, '').trim()) throw new Error('The script has no spoken lines');

  const videoId = await generateVideo({ avatarId: avatar.id, kind: avatar.kind, voiceId: r.voiceId, text: sp.text, speed: r.speed, background: r.background, title: script.title });

  const idx = ((db.prepare('SELECT COALESCE(MAX(idx),0) m FROM takes WHERE session_id=?').get(r.sessionId) as any).m as number) + 1;
  const timeline = db.prepare('SELECT id FROM timelines WHERE session_id=? ORDER BY created_at LIMIT 1').get(r.sessionId) as any;
  const dir = takeDir(r.sessionId, idx);
  fs.mkdirSync(dir, { recursive: true });
  const files: StoredFile[] = [{ cam: 1, label: `HeyGen · ${avatar.name}`, raw: path.join(dir, 'cam1.raw.mp4'), mp4: null }];
  const id = nanoid(10);
  // TTS audio is already clean: only level it, no noise reduction / low cut / compression.
  const mixer = { ...DEFAULT_MIXER, lowCut: false, noise: 'off', enhance: false, limiter: true };
  db.prepare('INSERT INTO takes (id,session_id,timeline_id,idx,started_at,status,files_json,settings_json) VALUES (?,?,?,?,?,?,?,?)').run(
    id,
    r.sessionId,
    timeline?.id ?? null,
    idx,
    new Date().toISOString(),
    'generating',
    JSON.stringify(files),
    JSON.stringify({ mixer, heygen: { video_id: videoId, avatar_id: avatar.id, avatar_name: avatar.name, voice_id: r.voiceId, speed: r.speed, speech: sp } }),
  );
  db.prepare("UPDATE sessions SET mode='heygen' WHERE id=?").run(r.sessionId);
  poll(id);
  return { take_id: id, video_id: videoId };
}

const polling = new Set<string>();
const POLL_MS = Number(process.env.HEYGEN_POLL_MS ?? 15_000);

function poll(takeId: string) {
  if (polling.has(takeId)) return;
  polling.add(takeId);
  const started = Date.now();
  const tick = async () => {
    const row = db.prepare('SELECT * FROM takes WHERE id=?').get(takeId) as any;
    if (!row || row.status !== 'generating') return polling.delete(takeId);
    const s = JSON.parse(row.settings_json);
    try {
      const st = await videoStatus(s.heygen.video_id);
      if (st.status === 'completed' && st.videoUrl) {
        const files: StoredFile[] = JSON.parse(row.files_json);
        await download(st.videoUrl, files[0].raw);
        const p = await probe(files[0].raw);
        const markers = estimateMarkers(s.heygen.speech, p.duration);
        db.prepare("UPDATE takes SET status='processing', duration=?, markers_json=? WHERE id=?").run(p.duration, JSON.stringify(markers), takeId);
        polling.delete(takeId);
        await processTake(takeId, { step: () => {} }).catch(() => {});
        return;
      }
      if (st.status === 'failed') throw new Error(st.error ?? 'HeyGen could not render the video');
      if (Date.now() - started > 90 * 60_000) throw new Error('HeyGen took longer than 90 minutes; check the video in HeyGen');
      setTimeout(tick, POLL_MS);
    } catch (e) {
      // Network blips: keep polling; HeyGen failures: stop.
      const msg = (e as Error).message;
      if (/HeyGen (4\d\d)|could not render|longer than|failed/i.test(msg) && !/HeyGen 429/.test(msg)) {
        db.prepare("UPDATE takes SET status='error', error=? WHERE id=?").run(msg, takeId);
        polling.delete(takeId);
      } else setTimeout(tick, POLL_MS * 2);
    }
  };
  setTimeout(tick, Math.min(POLL_MS, 3000));
}

/** After a restart, pick up videos that were still rendering. */
export function resumeHeygenPolling() {
  for (const r of db.prepare("SELECT id FROM takes WHERE status='generating'").all() as any[]) poll(r.id);
}

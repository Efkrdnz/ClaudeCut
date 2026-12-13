import { addClips, clipEnd, freeOverlayLane, isPicture, LANE_INFO, newId, type Clip, type Edl, type LaneId } from './edl';
import type { Asset } from './types';

/** Frame size for a video of this shape: landscape 1920×1080, portrait 1080×1920, square 1080×1080. */
export function formatFor(w: number, h: number): [number, number] {
  const r = w / (h || 1);
  return r > 1.2 ? [1920, 1080] : r < 0.85 ? [1080, 1920] : r < 1.05 ? [1080, 1080] : [1920, 1080];
}

const isStill = (a: Asset) => a.kind === 'image' || /\.(png|jpe?g|webp|gif|bmp)$/i.test(a.url);
/** Sound-only media go on the audio tracks. */
export const isSound = (a: Asset) => a.kind === 'music' || a.kind === 'sfx' || a.kind === 'voice' || (!a.width && !isStill(a) && a.hasAudio);

const free = (e: Edl, lane: LaneId, t: number, d: number) => !e.clips.some((c) => c.lane === lane && c.start < t + d - 1e-3 && clipEnd(c) > t + 1e-3);

/**
 * Put a media item on the timeline at time t. With `lane` (a drop) it goes on that track if the kind matches
 * and the spot is free; without, it picks the usual track. A video on the main track (V1) brings its sound on A1,
 * linked. The first video into an empty timeline sets the frame size.
 */
export function placeAsset(e: Edl, a: Asset, t: number, lane?: LaneId | null): { edl: Edl; label: string } | { error: string } {
  t = Math.max(0, t);
  const sound = isSound(a);
  const still = isStill(a);
  const len = still ? 3 : Math.max(0.1, a.duration ?? 3);
  if (lane && LANE_INFO[lane].kind !== (sound ? 'audio' : 'video')) lane = null; // wrong kind of track: use the usual one
  let target: LaneId;
  let dur = len;
  if (lane) {
    target = lane;
    if (!free(e, target, t, dur)) return { error: `${LANE_INFO[target].name} already has something there.` };
  } else if (sound && a.kind === 'voice') {
    const l = (['A1', 'A3', 'A2'] as const).find((x) => free(e, x, t, dur)); // narration: the Voice track
    if (!l) return { error: 'Every sound track already has something there.' };
    target = l;
  }
  else if (sound) target = a.kind === 'sfx' ? 'A3' : 'A2';
  else if (a.kind === 'overlay') target = freeOverlayLane(e, t, dur);
  else if (free(e, 'V1', t, dur) && (!still || !e.clips.some((c) => c.lane === 'V1'))) target = 'V1'; // a still starts an empty main track
  else {
    target = 'V2';
    if (!still) dur = Math.min(dur, 5); // a cut-away
  }

  const clips: Clip[] = [];
  if (target === 'V1' && !still) {
    const link = newId();
    clips.push({ id: newId(), lane: 'V1', start: t, duration: dur, src: a.url, in: 0, muted: true, linkId: link, name: a.name } as Clip);
    if (a.hasAudio) clips.push({ id: newId(), lane: free(e, 'A1', t, dur) ? 'A1' : 'A2', start: t, duration: dur, src: a.url, in: 0, linkId: link, name: `${a.name} audio` } as Clip);
  } else {
    const c = { id: newId(), lane: target, start: t, duration: dur, src: a.url, in: 0, name: a.name, muted: isPicture(target) ? true : undefined } as Clip;
    if (a.kind === 'overlay') c.blend = still && a.url.toLowerCase().endsWith('.png') ? 'normal' : 'screen';
    if (!lane && target === 'A2') Object.assign(c, { gain: -16, duck: true });
    if (!lane && target === 'A3') Object.assign(c, { gain: -10 });
    clips.push(c);
  }

  let next = addClips(e, clips);
  if (next.clips.length === e.clips.length) return { error: `${LANE_INFO[target].name} is locked.` };
  // first picture into an empty timeline: match its shape
  const hadPicture = e.clips.some((c) => c.src && isPicture(c.lane));
  if (!hadPicture && !sound && a.width && a.height) {
    const [width, height] = formatFor(a.width, a.height);
    next = { ...next, width, height };
  }
  return { edl: next, label: `Add ${a.name}` };
}

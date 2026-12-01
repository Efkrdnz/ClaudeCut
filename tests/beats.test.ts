import { describe, expect, it } from 'vitest';
import { analyseAudio } from '../src/shared/beats';
import { applyCuts, applyMarkers, buildFxClips, type EditPlan } from '../src/shared/fxbuild';
import { emptyEdl, type Clip, type Edl } from '../src/shared/edl';
import { frameMap, regionToFrame, trackAt, trackPresence } from '../src/shared/track';
import { maskIndex } from '../src/shared/fx';

const SR = 22050;
/** Kick on 1 and 3, snare on 2 and 4, quiet off-beat hats; louder after `loudAt`. */
function drums(bpm: number, dur: number, t0: number, loudAt = Infinity) {
  const x = new Float32Array(SR * dur);
  const P = 60 / bpm;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < x.length; i++) x[i] = 0.01 * rnd();
  for (let t = t0, k = 0; t < dur; t += P, k++) {
    const o = Math.round(t * SR);
    for (let i = 0; i < SR * 0.2 && o + i < x.length; i++) {
      const tt = i / SR;
      if (k % 2 === 0) x[o + i] += 0.9 * Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-tt / 0.03)) * tt) * Math.exp(-tt / 0.08) + 0.3 * rnd() * Math.exp(-tt / 0.004);
      else x[o + i] += 0.5 * rnd() * Math.exp(-tt / 0.05);
    }
    const h = Math.round((t + P / 2) * SR);
    for (let i = 0; i < SR * 0.05 && h + i < x.length; i++) x[h + i] += 0.08 * rnd() * Math.exp(-i / (SR * 0.01));
  }
  for (let i = Math.floor(loudAt * SR); i < x.length; i++) x[i] *= 4;
  return x;
}

describe('audio analysis', () => {
  it.each([95, 128, 140, 174])('finds the tempo and the beats of %i BPM drums', (bpm) => {
    const a = analyseAudio(drums(bpm, 24, 0.3), SR);
    expect(a.bpm).not.toBeNull();
    expect(Math.abs(a.bpm! - bpm)).toBeLessThan(bpm * 0.02);
    const P = 60 / bpm;
    for (const b of a.beats) {
      const k = Math.round((b - 0.3) / P);
      expect(Math.abs(b - (0.3 + k * P))).toBeLessThan(0.025); // on the beat, not the off-beat hats
    }
    expect(a.beats.length).toBeGreaterThanOrEqual(Math.floor(((24 - 0.3) / P) * 0.9));
    expect(a.downbeats.length).toBeGreaterThan(a.beats.length / 5);
  });
  it('finds where it gets much louder', () => {
    const a = analyseAudio(drums(120, 30, 0.2, 18), SR);
    expect(a.drops.some((t) => Math.abs(t - 18) < 0.6)).toBe(true);
    expect(a.loud.db[Math.floor(25 * a.loud.rate)]).toBeGreaterThan(a.loud.db[Math.floor(10 * a.loud.rate)] + 8);
  });
  it('reports no beat for steady noise', () => {
    let seed = 3;
    const x = new Float32Array(SR * 10).map(() => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.2);
    expect(analyseAudio(x, SR).beats.length).toBeLessThan(5);
  });
});

const plan = (actions: EditPlan['actions'], trigger: EditPlan['trigger'] = { kind: 'audio', audio_event: 'beat' }): EditPlan => ({
  understood: '',
  trigger,
  target_object: '',
  needs_region: false,
  region_prompt: '',
  actions,
  notes: [],
});
const withClips = (clips: Partial<Clip>[]): Edl => ({ ...emptyEdl(), clips: clips.map((c, i) => ({ id: `c${i}`, lane: 'V1', start: 0, duration: 10, ...c }) as Clip) });

describe('cut / marker actions', () => {
  it('cuts the music on every beat, and only the music', () => {
    const e = withClips([
      { id: 'v', lane: 'V1', src: 'v.mp4', in: 0 },
      { id: 'm', lane: 'A2', src: 'song.mp3', in: 5, start: 1, duration: 8 },
    ]);
    const r = applyCuts(e, plan([{ type: 'cut', cut_target: 'music' }]), [0.5, 2, 3, 4.5, 9.5], []);
    const music = r.edl.clips.filter((c) => c.lane === 'A2').sort((a, b) => a.start - b.start);
    expect(music.map((c) => [c.start, c.duration])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1.5],
      [4.5, 4.5],
    ]);
    // the source keeps running across the pieces
    expect(music.map((c) => c.in)).toEqual([5, 6, 7, 8.5]);
    expect(r.edl.clips.filter((c) => c.lane === 'V1')).toHaveLength(1);
  });
  it('cuts the picture with its linked sound, piece after piece', () => {
    const e = withClips([
      { id: 'v', lane: 'V1', src: 'v.mp4', in: 0, linkId: 'L' },
      { id: 'a', lane: 'A1', src: 'v.mp4', in: 0, linkId: 'L' },
    ]);
    const r = applyCuts(e, plan([{ type: 'cut', cut_target: 'picture' }]), [2, 4, 6], []);
    expect(r.edl.clips.filter((c) => c.lane === 'V1')).toHaveLength(4);
    expect(r.edl.clips.filter((c) => c.lane === 'A1')).toHaveLength(4);
  });
  it('drops markers without duplicates', () => {
    const e = { ...withClips([]), markers: [{ t: 1, label: 'x' }] };
    const r = applyMarkers(e, plan([{ type: 'marker' }]), [
      { t: 1, label: 'beat 1' },
      { t: 1.5, label: 'beat 2' },
    ]);
    expect(r.markers).toEqual([
      { t: 1, label: 'x' },
      { t: 1.5, label: 'beat 2' },
    ]);
  });
});

describe('highlight while visible', () => {
  it('lasts for the stretch, follows the object and is gone when it leaves', () => {
    const track = [
      { t: 0, boxes: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.2 }] },
      { t: 2, boxes: [{ x: 0.5, y: 0.5, w: 0.2, h: 0.2 }] },
      { t: 2.5, boxes: [] },
    ];
    const b = buildFxClips(plan([{ type: 'highlight' }], { kind: 'visible' }), [{ t: 3, dur: 2.25, track }], {
      region: null,
      duration: 20,
      icon: () => null,
      sfxUrl: () => '',
      sfxNames: [],
    });
    expect(b.clips).toHaveLength(1);
    const c = b.clips[0];
    expect(c.start).toBe(3);
    expect(c.duration).toBe(2.25);
    expect(c.fx).toMatchObject({ type: 'flash', style: 'outline', count: 0 });
    const fx = c.fx as Extract<NonNullable<Clip['fx']>, { type: 'flash' }>;
    expect(trackAt(fx.track!, 1)[0].x).toBeCloseTo(0.3);
    expect(trackAt(fx.track!, 2.4)).toEqual([]); // past halfway to the "not there" check
    const pres = trackPresence(fx.track!, 0, c.duration, 0.05);
    expect(pres).toHaveLength(1);
    expect(pres[0][1]).toBeGreaterThan(2.2);
    expect(pres[0][1]).toBeLessThan(2.3);
  });
  it('skips a moment where the object was never found', () => {
    const b = buildFxClips(plan([{ type: 'highlight' }], { kind: 'visible' }), [{ t: 3, dur: 2 }], { region: null, duration: 20, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect(b.clips).toHaveLength(0);
    expect(b.warnings[0]).toMatch(/Couldn’t find/);
  });
  it('shows a mask frame only inside the tracked stretch', () => {
    const m = { fps: 10, count: 20, t0: 0.5 };
    expect(maskIndex(m, 0.4)).toBe(-1);
    expect(maskIndex(m, 0.5)).toBe(0);
    expect(maskIndex(m, 2.45)).toBe(19);
    expect(maskIndex(m, 2.5)).toBe(-1); // no frozen last frame after the track ends
  });
});

describe('framing boxes like the video', () => {
  const src = { w: 1920, h: 1080 };
  const out = { w: 1920, h: 1080 };
  it('is the identity for a plain full-frame clip', () => {
    const c = { id: 'a', lane: 'V1', start: 0, duration: 5, src: 'x' } as Clip;
    const r = regionToFrame({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, frameMap(c, 0, src, out), src, out)!;
    expect(r.x).toBeCloseTo(0.25);
    expect(r.w).toBeCloseTo(0.5);
  });
  it('follows a crop + fill (taskbar cut off and scaled up)', () => {
    // bottom 5 % cut off; scaled up so it fills the frame again
    const c = { id: 'a', lane: 'V1', start: 0, duration: 5, src: 'x', crop: { l: 0, t: 0, r: 0, b: 0.05 }, tf: { scale: 1 / 0.95 } } as Clip;
    const fm = frameMap(c, 0, src, out);
    const r = regionToFrame({ x: 0.5, y: 0.0, w: 0.1, h: 0.1 }, fm, src, out)!;
    // the top edge stays at the top; boxes grow by 1/0.95
    expect(r.y).toBeCloseTo(0, 2);
    expect(r.h).toBeCloseTo(0.1 / 0.95, 3);
    // something in the cropped-off taskbar is gone
    expect(regionToFrame({ x: 0.1, y: 0.96, w: 0.2, h: 0.04 }, fm, src, out)).toBeNull();
  });
  it('follows position keyframes', () => {
    const c = { id: 'a', lane: 'V1', start: 0, duration: 4, src: 'x', kf: { x: [{ t: 0, v: 0, ease: 'linear' }, { t: 4, v: 0.25, ease: 'linear' }] } } as unknown as Clip;
    const r = regionToFrame({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, frameMap(c, 2, src, out), src, out)!;
    expect(r.x).toBeCloseTo(0.225, 3);
  });
});

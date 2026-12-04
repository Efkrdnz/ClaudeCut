import { describe, expect, it } from 'vitest';
import { addClips, deleteClips, emptyEdl, edlDuration, moveClip, normaliseEdl, slipClip, snapTime, splitAt, trimClip, type Clip } from '../src/shared/edl';
import { buildAss, buildSrt, chunkWords } from '../src/shared/captions';

const v = (id: string, start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({ id, lane: 'V1', start, duration, src: '/media/a.mp4', in: 10, ...extra });

describe('edl ops', () => {
  const base = addClips(emptyEdl(), [v('a', 0, 2, { linkId: 'L' }), { id: 'a2', lane: 'A1', start: 0, duration: 2, src: '/media/a.mp4', in: 10, linkId: 'L' }, v('b', 2, 3)]);

  it('normalises partial documents', () => {
    const e = normaliseEdl({ version: 1, clips: [] });
    expect(e.lanes.map((l) => l.id)).toEqual(['X1', 'G1', 'T2', 'T1', 'O6', 'O5', 'O4', 'O3', 'O2', 'O1', 'V2', 'V1', 'A1', 'A2', 'A3']);
  });

  it('splits linked clips together and keeps source time in sync', () => {
    const e = splitAt(base, 1.5);
    const right = e.clips.filter((c) => c.start === 1.5);
    expect(right).toHaveLength(2);
    expect(right.every((c) => c.in === 11.5 && c.duration === 0.5)).toBe(true);
    expect(right[0].linkId).toBe(right[1].linkId);
    expect(right[0].linkId).not.toBe('L');
  });

  it('trims the left edge and moves the source in-point', () => {
    const e = trimClip(base, 'b', 'left', 2.5);
    const b = e.clips.find((c) => c.id === 'b')!;
    expect([b.start, b.duration, b.in]).toEqual([2.5, 2.5, 10.5]);
  });

  it('cannot trim before the source starts', () => {
    const e = trimClip(base, 'b', 'left', 0);
    expect(e.clips.find((c) => c.id === 'b')!.start).toBe(0); // in 10 → can go back 2 s to t=0
  });

  it('moves linked partners and ripple-deletes', () => {
    const m = moveClip(base, 'a', 1);
    expect(m.clips.find((c) => c.id === 'a2')!.start).toBe(1);
    const d = deleteClips(base, ['a'], true);
    expect(d.clips.map((c) => [c.id, c.start])).toEqual([['b', 0]]);
    expect(edlDuration(d)).toBe(3);
  });

  it('slips and snaps', () => {
    expect(slipClip(base, 'a', 4).clips.find((c) => c.id === 'a2')!.in).toBe(4);
    expect(snapTime(base, 2.04, 0.1)).toBe(2);
  });

  it('respects locked lanes', () => {
    const locked = { ...base, lanes: base.lanes.map((l) => (l.id === 'V1' ? { ...l, locked: true } : l)) };
    expect(moveClip(locked, 'b', 9).clips.find((c) => c.id === 'b')!.start).toBe(2);
  });
});

describe('captions', () => {
  it('chunks on size, pauses and sentence ends', () => {
    const w = (s: string, a: number, b: number) => ({ w: s, start: a, end: b });
    const chunks = chunkWords([w('Stop', 0, 0.3), w('using', 0.3, 0.5), w('it.', 0.5, 0.8), w('Here', 0.9, 1), w('is', 1, 1.1), w('why', 2, 2.2)]);
    expect(chunks.map((c) => c.map((x) => x.w).join(' '))).toEqual(['Stop using it.', 'Here is', 'why']);
  });

  it('builds ASS with one event per highlighted word, and SRT', () => {
    let e = emptyEdl();
    e = addClips(e, [
      { id: 't', lane: 'T1', start: 1, duration: 1, words: [{ w: 'Hello', start: 0, end: 0.4 }, { w: 'world', start: 0.5, end: 0.9 }] },
      { id: 'x', lane: 'T2', start: 0, duration: 2, text: '5 HABITS' },
      { id: 'p', lane: 'V2', start: 2, duration: 1, placeholder: 'Screen recording: settings page' },
    ]);
    const ass = buildAss(e);
    expect(ass.match(/^Dialogue: 2,/gm)).toHaveLength(2);
    expect(ass).toContain('0:00:01.00,0:00:01.50,Caption');
    expect(ass).toContain('Title,,0,0,0,,5 HABITS');
    expect(ass).toContain('[ Screen recording: settings page ]');
    expect(buildSrt(e)).toBe('1\n00:00:01,000 --> 00:00:02,000\nHello world\n');
  });
});

import { describe, expect, it } from 'vitest';
import { findOccurrences, prompterTranscript, rankCandidates, spanToRanges, type Candidate, type TWord } from '../src/shared/align';

const say = (text: string, t0 = 0, step = 0.3): TWord[] => text.split(' ').map((w, i) => ({ w, start: t0 + i * step, end: t0 + i * step + 0.25 }));

describe('alignment', () => {
  it('finds a line and its retake, best first', () => {
    // flubbed first attempt, then a clean retake
    const words = [...say('Seven reels. One uh afternoon wait', 0), ...say('Seven reels. One afternoon.', 5)];
    const occ = findOccurrences('Seven reels. One afternoon.', words);
    expect(occ).toHaveLength(2);
    expect(occ[0].score).toBe(1);
    expect(words[occ[0].from].start).toBe(5);
  });

  it('does not match an unrelated line', () => {
    expect(findOccurrences('Comment batch for the sheet', say('Seven reels one afternoon'))).toHaveLength(0);
  });

  it('prefers the later take on near-ties', () => {
    const c = (id: string, score: number, takeIdx: number): Candidate => ({ id, shot: 1, takeId: 't', takeIdx, score, from: 0, to: 1, start: 0, end: 1, text: '' });
    expect(rankCandidates([c('a', 0.95, 2), c('b', 0.93, 3), c('c', 0.7, 4)]).map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });

  it('cuts fillers and long pauses into separate ranges', () => {
    const words: TWord[] = [
      { w: 'Here', start: 0, end: 0.2 },
      { w: 'um', start: 0.3, end: 0.6 },
      { w: 'are', start: 0.8, end: 1 },
      { w: 'five', start: 2.5, end: 2.8 }, // 1.5 s pause before this
      { w: 'steps', start: 2.85, end: 3.1 },
    ];
    const r = spanToRanges(words);
    expect(r.fillers).toBe(1);
    expect(r.ranges.map((x) => x.words.map((w) => w.w).join(' '))).toEqual(['Here', 'are', 'five steps']);
    expect(r.removed).toBeGreaterThan(1);
  });

  it('builds a prompter-timed transcript from shot markers', () => {
    const tw = prompterTranscript(
      [
        { t: 2, kind: 'shot', shot: 1 },
        { t: 4, kind: 'shot', shot: 2 },
      ],
      new Map([
        [1, 'Seven reels.'],
        [2, 'One afternoon.'],
      ]),
      120,
      6,
    );
    expect(tw.map((w) => [w.w, w.start])).toEqual([
      ['Seven', 2],
      ['reels.', 2.5],
      ['One', 4],
      ['afternoon.', 4.5],
    ]);
  });
});

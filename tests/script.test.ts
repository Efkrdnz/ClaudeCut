import { describe, expect, it } from 'vitest';
import { parseSections, planShots, readTime, sectionCount, shotListSummary, spokenWords } from '../src/shared/script';
import { SLOT_LABEL, type Shot } from '../src/shared/types';

const shot = (index: number, duration: number, words: string, type: Shot['type'] = 'talking_head'): Shot => ({
  index,
  start: 0,
  end: duration,
  duration,
  type,
  role: 'setup',
  words,
  onscreen_text: '',
  notes: '',
});

describe('script helpers', () => {
  it('reads like the reference: 66 words at 184 wpm → 0:22', () => {
    expect(readTime(66, 184)).toBe('0:22');
  });

  it('counts only spoken words', () => {
    const body = '## Shot 1 · Hook · Camera on you\nStop doing this now.\n> visual: punch in\n[pause] Really.';
    expect(spokenWords(body)).toBe(5);
    expect(sectionCount(body)).toBe(1);
  });

  it('splits sections and links them to shots', () => {
    const secs = parseSections('Intro line\n## Shot 1 · Hook\nOne two\n## Shot 2 · Setup\nThree');
    expect(secs.map((s) => [s.shotIndex, s.words])).toEqual([
      [null, 2],
      [1, 2],
      [2, 1],
    ]);
  });

  it('budgets words from what the swipe said per shot', () => {
    const plan = planShots([shot(1, 2, 'stop using it wrong'), shot(2, 1.5, '', 'broll'), shot(3, 3, 'follow for more')], 3);
    expect(plan.map((p) => p.word_budget)).toEqual([4, 0, 3]);
    expect(plan[1].slot).toBe('broll');
  });

  it('falls back to duration × rate without a transcript', () => {
    expect(planShots([shot(1, 2, ''), shot(2, 1, '')], 0).map((p) => p.word_budget)).toEqual([5, 3]);
  });

  it('summarises the shot list like the reference', () => {
    const plan = planShots([shot(1, 1, 'a'), shot(2, 1, 'b', 'screen_recording'), shot(3, 1, 'c', 'broll')], 2);
    expect(shotListSummary(plan, SLOT_LABEL)).toBe('Shot list: 3 shots, Camera on you, Screen recording, B-roll');
  });
});

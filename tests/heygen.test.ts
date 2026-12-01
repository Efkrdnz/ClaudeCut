import { describe, expect, it } from 'vitest';
import { estimateMarkers, scriptToSpeech } from '../src/server/integrations/heygenTakes';

const body = '## Shot 1 · Hook\nSeven reels. One afternoon.\n\n## Shot 2 · B-roll\n\n## Shot 3 · Setup\nHere are five steps.\n> visual: tape on the floor';
const plan = [
  { index: 1, duration: 1, word_budget: 4 },
  { index: 2, duration: 1.5, word_budget: 0 },
  { index: 3, duration: 2, word_budget: 4 },
];

describe('heygen script → speech', () => {
  it('speaks lines, turns silent shots into pauses, drops direction lines', () => {
    const sp = scriptToSpeech(body, plan, true);
    expect(sp.text).toBe('Seven reels. One afternoon. <break time="1.5s"/> Here are five steps.');
    expect(sp.shots.map((s) => [s.shot, s.words, s.pause])).toEqual([
      [1, 4, 0],
      [2, 0, 1.5],
      [3, 4, 0],
    ]);
  });

  it('skips pauses for voices that cannot do them', () => {
    expect(scriptToSpeech(body, plan, false).text).toBe('Seven reels. One afternoon. Here are five steps.');
  });

  it('estimates shot starts from word counts and pauses', () => {
    const m = estimateMarkers(scriptToSpeech(body, plan, true), 5.25); // 8 words in 3.5 s + 1.5 s pause + 0.25 lead
    expect(m.map((x) => [x.shot, x.t])).toEqual([
      [1, 0.25],
      [2, 2],
      [3, 3.5],
    ]);
  });
});

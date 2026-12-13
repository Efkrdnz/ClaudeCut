import { describe, expect, it } from 'vitest';
import { historyText } from '../src/server/commands/history';

const plan = (understood: string) => ({ understood, trigger: { kind: 'playhead' }, actions: [{ type: 'animate', scale_to: 1.3, duration: 2 }], notes: [] });

describe('chat history for Claude', () => {
  it('first message', () => {
    expect(historyText([])).toMatch(/first message/);
  });
  it('shows what came of each plan, with the plan of recent turns', () => {
    const h = historyText([
      { role: 'user', text: 'zoom in here' },
      { role: 'assistant', text: 'I’ll zoom in.', status: 'applied', plan: plan('Zooms in 1.3× over 2 s.') },
      { role: 'user', text: 'what is said at 0:03?' },
      { role: 'assistant', text: 'You say "let’s go".', status: 'answer', plan: { ...plan('x'), ask: true } },
    ]);
    expect(h).toContain('Editor: "zoom in here"');
    expect(h).toContain('[applied]');
    expect(h).toContain('"scale_to":1.3');
    expect(h).toContain('[no change]');
    expect(h.split('\n')).toHaveLength(4);
  });
  it('older plans shrink to their summary and only the last 14 turns are kept', () => {
    const turns = Array.from({ length: 20 }, (_, i) => (i % 2 ? { role: 'assistant' as const, text: `r${i}`, status: 'dismissed' as const, plan: plan(`plan ${i}`) } : { role: 'user' as const, text: `m${i}` }));
    const h = historyText(turns).split('\n');
    expect(h).toHaveLength(14);
    expect(h[1]).toContain('Plan: plan 7');
    expect(h[1]).not.toContain('scale_to');
    expect(h[13]).toContain('scale_to');
    expect(h[13]).toContain('not applied');
  });
});

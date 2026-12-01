import { describe, expect, it } from 'vitest';
import { rankModel } from '../src/server/ai/gemini';

describe('gemini model fallback', () => {
  it('picks the newest plain Flash model', () => {
    const names = ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-pro', 'gemini-2.5-flash-preview-tts', 'text-embedding-004', 'gemini-2.5-flash-image'];
    const best = names.filter((n) => rankModel(n) >= 0).sort((a, b) => rankModel(b) - rankModel(a));
    expect(best[0]).toBe('gemini-3-flash-preview');
    expect(best).not.toContain('gemini-2.5-pro');
    expect(best).not.toContain('gemini-2.5-flash-preview-tts');
    expect(rankModel('models/gemini-2.5-flash')).toBeGreaterThan(rankModel('gemini-2.5-flash-lite'));
  });
});

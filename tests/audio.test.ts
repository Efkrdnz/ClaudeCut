import { describe, expect, it } from 'vitest';
import { autoChart, buildAudioChain, correctionToFfmpeg, DEFAULT_MIXER } from '../src/shared/audio';

describe('mixer → ffmpeg chain', () => {
  it('builds the default chain in order', () => {
    const c = buildAudioChain(DEFAULT_MIXER);
    expect(c.split(',').map((f) => f.split('=')[0])).toEqual(['highpass', 'afftdn', 'acompressor', 'deesser', 'loudnorm', 'alimiter']);
    expect(c).toContain('alimiter=limit=0.891'); // -1 dB
  });
  it('is empty when everything is off', () => {
    expect(buildAudioChain({ ...DEFAULT_MIXER, lowCut: false, noise: 'off', limiter: false, enhance: false })).toBe('');
  });
});

describe('auto chart', () => {
  it('neutralises a warm cast and lifts exposure', () => {
    const c = autoChart({ r: 120, g: 90, b: 60 });
    expect(c.r).toBeLessThan(1);
    expect(c.b).toBeGreaterThan(1);
    expect(c.exposure).toBeGreaterThan(1);
    expect(correctionToFfmpeg(c)).toMatch(/^colorchannelmixer=rr=/);
  });
});

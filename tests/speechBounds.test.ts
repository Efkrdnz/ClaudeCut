import { describe, expect, it } from 'vitest';
import { speechBounds } from '../src/server/media/speechBounds';

const R = 16000;
function clip(parts: [number, number][]): Float32Array {
  // [seconds, amplitude]: amplitude 0 = room noise only
  const total = parts.reduce((a, p) => a + p[0], 0);
  const out = new Float32Array(Math.round(total * R));
  let i = 0;
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.004;
  for (const [s, a] of parts) for (let k = 0; k < Math.round(s * R); k++, i++) out[i] = noise() + a * Math.sin((i / R) * 2 * Math.PI * 220);
  return out;
}

describe('speechBounds', () => {
  it('cuts the dead air before and after the voice, with a little padding', () => {
    const b = speechBounds(clip([[1.6, 0], [2, 0.3], [0.4, 0.02], [1, 0.3], [1.2, 0]]), R)!;
    expect(b.start).toBeGreaterThan(1.4);
    expect(b.start).toBeLessThan(1.6);
    expect(b.end).toBeGreaterThan(5);
    expect(b.end).toBeLessThan(5.4);
  });
  it('keeps quiet pauses inside the speech', () => {
    const b = speechBounds(clip([[0.5, 0], [1, 0.3], [1, 0], [1, 0.3], [0.5, 0]]), R)!;
    expect(b.end - b.start).toBeGreaterThan(3);
  });
  it('ignores a single click', () => {
    const b = speechBounds(clip([[1, 0], [0.02, 0.9], [1, 0], [1, 0.3], [0.5, 0]]), R)!;
    expect(b.start).toBeGreaterThan(1.8);
  });
  it('leaves silence or noise-only recordings alone', () => {
    expect(speechBounds(clip([[3, 0]]), R)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { fishVoiceId } from '../src/server/ai/fish';
import { fishIdOf, isFishVoice } from '../src/shared/tts';

const ID = '15a5712c4d3c41d1bebfc7ac3b5490b3';

describe('Fish Audio voices', () => {
  it('reads a voice id from a bare id or any fish.audio link', () => {
    expect(fishVoiceId(ID)).toBe(ID);
    expect(fishVoiceId(` ${ID.toUpperCase()} `)).toBe(ID);
    expect(fishVoiceId(`https://fish.audio/m/${ID}/`)).toBe(ID);
    expect(fishVoiceId(`https://fish.audio/app/text-to-speech/?modelId=${ID}&x=1`)).toBe(ID);
    expect(fishVoiceId('https://fish.audio/discovery')).toBeNull();
    expect(fishVoiceId('abc')).toBeNull();
  });
  it('tells Fish voices from Gemini voices in the voice setting', () => {
    expect(isFishVoice(`fish:${ID}`)).toBe(true);
    expect(fishIdOf(`fish:${ID}`)).toBe(ID);
    expect(isFishVoice('Puck')).toBe(false);
    expect(`fish:${ID}`.length).toBeLessThanOrEqual(40); // fits the plan's ttsVoice field
  });
});

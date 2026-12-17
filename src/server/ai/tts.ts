/**
 * Text to speech with Gemini: the text (with a reading direction) → 24 kHz mono PCM → a WAV in the media
 * folder. Gemini follows plain-language direction ("excited", "whisper this part").
 */
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { ai } from './gemini';
import { recordUsage } from './usage';
import { config } from '../config';
import { TTS_STYLES, TTS_VOICES, fishIdOf, isFishVoice, type FishModel } from '../../shared/tts';
import { fishSpeak } from './fish';
import { probeMedia } from '../media/ffmpeg';

let ttsModel: string | null = null;
/** The best TTS model this key can use: newest version, Flash (fast, cheap) before Pro. */
async function pickTtsModel(): Promise<string> {
  if (ttsModel) return ttsModel;
  const names: string[] = [];
  try {
    const pager = await ai().models.list({ config: { pageSize: 100 } });
    for await (const m of pager) if (m.name && /tts/.test(m.name)) names.push(m.name.replace(/^models\//, ''));
  } catch {
    /* listing can fail: use the known one */
  }
  const score = (n: string) => parseFloat(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? '0') * 10 + (/flash/.test(n) ? 5 : 0) - (/lite/.test(n) ? 2 : 0);
  ttsModel = names.sort((a, b) => score(b) - score(a))[0] ?? 'gemini-2.5-flash-preview-tts';
  return ttsModel;
}

/** PCM s16le → WAV. */
export function wav(pcm: Buffer, rate = 24000, channels = 1): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export interface Speech {
  file: string;
  duration: number;
  voice: string;
  model: string;
  /** Something worth telling the editor (e.g. the free tier was used). */
  note?: string;
}

/**
 * Speak `text`. `voice` is a Gemini voice name, or "fish:<id>" for a Fish Audio voice (your clones
 * included); `style` is a preset id or (Gemini only) free direction.
 */
export async function speak(text: string, voice: string, style?: string, opts: { fishModel?: FishModel } = {}): Promise<Speech> {
  if (isFishVoice(voice)) {
    const r = await fishSpeak(text, fishIdOf(voice), style, opts.fishModel);
    const duration = await probeMedia(r.file).then((m) => m.duration).catch(() => 0);
    return { file: r.file, duration, voice, model: `fish ${r.model}`, note: r.note };
  }
  const v = TTS_VOICES.find((x) => x.id.toLowerCase() === voice.toLowerCase())?.id ?? 'Puck';
  const direction = TTS_STYLES.find((s) => s.id === style)?.prompt ?? (style?.trim() ? style.trim() : '');
  const model = await pickTtsModel();
  const run = async (prompt: string) => {
    const res = await ai().models.generateContent({
      model,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v } } } },
    });
    const u = res.usageMetadata;
    recordUsage({ provider: 'gemini', model, task: 'tts', input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0 });
    const part = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part?.inlineData?.data) throw new Error(`Gemini returned no audio${res.candidates?.[0]?.finishReason ? ` (${res.candidates[0].finishReason})` : ''}.`);
    const rate = Number(part.inlineData.mimeType?.match(/rate=(\d+)/)?.[1] ?? 24000);
    return { pcm: Buffer.from(part.inlineData.data, 'base64'), rate };
  };
  let out = await run(ttsPrompt(text, direction));
  // If the reading direction got read out too, the audio runs far longer than the script: redo it with the words alone.
  if (direction && spokeTooLong(text, out.pcm.length / (out.rate * 2))) out = await run(ttsPrompt(text, ''));
  const { pcm, rate } = out;
  const dir = path.join(config.mediaDir, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${nanoid(10)}.wav`);
  fs.writeFileSync(file, wav(pcm, rate));
  return { file, duration: pcm.length / (rate * 2), voice: v, model };
}

/**
 * The prompt Gemini TTS gets. Direction and words are kept in clearly marked parts (the layout Google's
 * speech guide uses), so the model performs the notes instead of reading them aloud.
 */
export function ttsPrompt(text: string, direction: string): string {
  const words = text.trim();
  if (!direction) return words; // nothing to misread: just the words
  return [
    '### DIRECTOR\'S NOTES (how to perform it; never say these out loud)',
    direction,
    '',
    'Speak only the words under TRANSCRIPT, word for word. Say nothing else.',
    '',
    '#### TRANSCRIPT',
    words,
  ].join('\n');
}

/** True when audio is much longer than the script could take: the notes were probably spoken too. */
export function spokeTooLong(text: string, seconds: number): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return seconds > (words / 2.6) * 1.6 + 2;
}

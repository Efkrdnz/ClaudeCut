/**
 * Transcription with word timings.
 * 1. whisper.cpp (local, GPU with the cuBLAS build) when WHISPER_CPP_PATH + WHISPER_MODEL_PATH are set.
 * 2. Gemini fallback (timings are approximate).
 * 3. Otherwise no transcript.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { extractWav16k, run } from '../media/ffmpeg';
import { geminiAvailable, geminiJson, type UploadedVideo } from '../ai/gemini';
import type { Transcript, Word } from '../../shared/types';

export const whisperAvailable = () =>
  !!config.whisper.bin && !!config.whisper.model && fs.existsSync(config.whisper.bin) && fs.existsSync(config.whisper.model);

export async function transcribe(videoPath: string, workDir: string, video?: UploadedVideo): Promise<Transcript> {
  if (whisperAvailable()) return whisperCpp(videoPath, workDir);
  if (geminiAvailable() && video) return geminiTranscript(video);
  return { text: '', words: [], source: 'none' };
}

async function whisperCpp(videoPath: string, workDir: string): Promise<Transcript> {
  const wav = path.join(workDir, 'audio16k.wav');
  await extractWav16k(videoPath, wav);
  const base = path.join(workDir, 'whisper');
  // -ml 1 -sow: one word per segment, split on word boundaries → word timestamps.
  const r = await run(config.whisper.bin, ['-m', config.whisper.model, '-f', wav, '-ml', '1', '-sow', '-oj', '-of', base, '-np'], {
    timeoutMs: 15 * 60_000,
  });
  if (r.code !== 0) throw new Error(`whisper.cpp failed: ${r.stderr.slice(-400)}`);
  const j = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
  const words: Word[] = (j.transcription ?? [])
    .map((s: any) => ({ w: String(s.text).trim(), start: s.offsets.from / 1000, end: s.offsets.to / 1000 }))
    .filter((w: Word) => w.w && !/^\[.*\]$/.test(w.w));
  fs.rmSync(wav, { force: true });
  return { text: words.map((w) => w.w).join(' '), words, source: 'whisper.cpp' };
}

const GEMINI_TRANSCRIPT_SCHEMA = {
  type: 'object',
  properties: {
    words: {
      type: 'array',
      items: {
        type: 'object',
        properties: { w: { type: 'string' }, start: { type: 'number' }, end: { type: 'number' } },
        required: ['w', 'start', 'end'],
      },
    },
  },
  required: ['words'],
};

async function geminiTranscript(video: UploadedVideo): Promise<Transcript> {
  const r = await geminiJson<{ words: Word[] }>({
    task: 'transcribe',
    video,
    prompt:
      'Transcribe every spoken word in this video. Return each word with its start and end time in seconds from the start of the video. Do not include on-screen text that is not spoken.',
    schema: GEMINI_TRANSCRIPT_SCHEMA,
  });
  const words = (r.words ?? []).filter((w) => w.w?.trim());
  return { text: words.map((w) => w.w).join(' '), words, source: 'gemini' };
}

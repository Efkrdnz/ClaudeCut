// Dev helper: apply tests/fixtures/labelled-swipe.json to an analyzed swipe of the synthetic
// test reel, standing in for Gemini + whisper when they are not configured.
// Usage: npx tsx scripts/apply-fixture-labels.ts <swipe_id>
import fs from 'node:fs';
import { getSwipe, updateSwipe } from '../src/server/swipe/repo';
import { computeStats } from '../src/shared/stats';

const id = process.argv[2];
const s = getSwipe(id);
if (!s || !s.stats) throw new Error('swipe not ready');
const fx = JSON.parse(fs.readFileSync('tests/fixtures/labelled-swipe.json', 'utf8'));
if (fx.shots.length !== s.shots.length) throw new Error(`fixture has ${fx.shots.length} shots, swipe has ${s.shots.length}`);
const words: { w: string; start: number; end: number }[] = [];
const shots = s.shots.map((sh, i) => {
  const f = fx.shots[i];
  const ws = f.words.split(/\s+/).filter(Boolean);
  ws.forEach((w: string, k: number) => {
    const step = sh.duration / ws.length;
    words.push({ w, start: sh.start + k * step, end: sh.start + (k + 1) * step });
  });
  return { ...sh, type: f.type, role: f.role, words: f.words, onscreen_text: f.onscreen_text, notes: f.notes };
});
updateSwipe(id, {
  title: fx.title,
  creator: fx.creator,
  shots_json: JSON.stringify(shots),
  transcript_json: JSON.stringify({ text: words.map((w) => w.w).join(' '), words, source: 'none' }),
  stats_json: JSON.stringify(computeStats(s.stats.duration, shots, words.length)),
  meta_json: JSON.stringify({ ...s.meta, classifier: 'fixture' }),
});
console.log('labelled', id, computeStats(s.stats.duration, shots, words.length));

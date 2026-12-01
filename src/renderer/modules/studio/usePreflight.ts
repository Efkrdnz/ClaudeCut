import { useEffect, useState } from 'react';
import { useLevels, useStudio } from '../../lib/studio';

export interface PreflightItem {
  level: 'fix' | 'check';
  text: string;
}

/**
 * "2 To Fix Before You Film, 1 To Check".
 * Fix = the take would be broken or lost. Check = it would work but is probably not what you want.
 */
export function usePreflight(): PreflightItem[] {
  const s = useStudio();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000); // re-evaluate level-based checks
    return () => clearInterval(t);
  }, []);
  const L = useLevels.getState();
  const now = Date.now();
  const items: PreflightItem[] = [];

  if (!s.sessionId) items.push({ level: 'fix', text: 'Pick what you are filming (a Film Queue session).' });
  const live = s.setup.cameras.filter((c) => s.cams[c.cam]?.stream);
  if (!live.length) items.push({ level: 'fix', text: 'No camera is connected.' });
  for (const c of s.setup.cameras) {
    const r = s.cams[c.cam];
    if (r?.error) items.push({ level: 'fix', text: `${c.label}: ${r.error}` });
  }
  if (!s.mic.stream) items.push({ level: 'fix', text: s.mic.error ? `Microphone: ${s.mic.error}` : 'No microphone.' });
  else if (s.setup.mixer.muted) items.push({ level: 'fix', text: 'MIC 1 is muted: the take would have no sound.' });
  if (s.preflight) {
    if (!s.preflight.ffmpeg) items.push({ level: 'fix', text: 'ffmpeg is missing, so takes cannot be processed.' });
    const gb = s.preflight.diskFreeBytes / 1e9;
    if (s.preflight.diskFreeBytes >= 0 && gb < 5) items.push({ level: 'fix', text: `Only ${gb.toFixed(1)} GB free on the data drive.` });
    else if (s.preflight.diskFreeBytes >= 0 && gb < 20) items.push({ level: 'check', text: `${gb.toFixed(0)} GB free on the data drive. 10 minutes with 4 cameras uses about 7 GB (raw + processed).` });
    if (s.preflight.videoEncoder === 'libx264') items.push({ level: 'check', text: 'No GPU encoder found; takes are processed on the CPU (slower).' });
  }

  if (s.mic.stream && now - L.lastClipAt < 5000) items.push({ level: 'check', text: 'Mic is clipping. Lower the input gain.' });
  if (s.mic.stream && !s.setup.mixer.muted && L.lastSignalAt && now - L.lastSignalAt > 8000) items.push({ level: 'check', text: 'No mic signal for a while. Is the right mic selected?' });

  for (const c of live) {
    const r = s.cams[c.cam];
    const short = Math.min(r.width ?? 0, r.height ?? 0);
    if (short && short < 1080) items.push({ level: 'check', text: `${c.label} is ${r.width}×${r.height}; the project is 1080×1920.` });
    if (r.fps && r.fps < 29) items.push({ level: 'check', text: `${c.label} runs at ${r.fps.toFixed(0)} fps; the project is 30p.` });
  }
  if (!s.prompterReady) items.push({ level: 'check', text: 'No teleprompter is open with a script.' });
  return items;
}

export function preflightLabel(items: PreflightItem[]): string {
  const fix = items.filter((i) => i.level === 'fix').length;
  const check = items.filter((i) => i.level === 'check').length;
  if (!fix && !check) return 'Ready to film';
  return [fix && `${fix} To Fix Before You Film`, check && `${check} To Check`].filter(Boolean).join(', ');
}

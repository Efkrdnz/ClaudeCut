/**
 * Studio runtime: cameras, mic, meters and recording.
 *
 * Kept outside React on purpose: switching a pane's module unmounts the Studio UI, and that must
 * never stop a recording. Components read state through the zustand stores below.
 */
import { create } from 'zustand';
import type { CameraConfig, Preflight, StudioSetup, Take, TakeMarker } from '@shared/types';
import { autoChart, DEFAULT_MIXER, EQ_BANDS, NO_CORRECTION, type MixerSettings } from '@shared/audio';
import { api } from './api';

// ── Prompter link (same-origin windows/panes) ────────────────────────────────
export type PrompterMsg =
  | { type: 'rec'; on: boolean }
  | { type: 'load'; scriptId: string }
  | { type: 'shot'; shot: number }
  | { type: 'ready'; scriptId: string }
  | { type: 'ping' };
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('ark-prompter') : null;
const localListeners = new Set<(m: PrompterMsg) => void>();
/**
 * Studio ↔ prompter messages. A BroadcastChannel never delivers to the object that sent the
 * message, so listeners in the same window (prompter pane next to the Studio) are called directly
 * and other windows (the prompter monitor) get it through the channel.
 */
export const prompterChannel = {
  postMessage(m: PrompterMsg) {
    channel?.postMessage(m);
    localListeners.forEach((fn) => queueMicrotask(() => fn(m)));
  },
  listen(fn: (m: PrompterMsg) => void) {
    const onMsg = (e: MessageEvent<PrompterMsg>) => fn(e.data);
    channel?.addEventListener('message', onMsg);
    localListeners.add(fn);
    return () => {
      channel?.removeEventListener('message', onMsg);
      localListeners.delete(fn);
    };
  },
};

// ── Stores ───────────────────────────────────────────────────────────────────
export interface CamRuntime {
  stream: MediaStream | null;
  error: string | null;
  width?: number;
  height?: number;
  fps?: number;
}

export interface RecordingState {
  takeId: string;
  startedAt: number; // performance.now()
  wallStart: string;
  markers: TakeMarker[];
  bytes: number;
  uploadErrors: number;
}

interface StudioState {
  ready: boolean;
  permissionError: string | null;
  videoDevices: MediaDeviceInfo[];
  audioDevices: MediaDeviceInfo[];
  setup: StudioSetup;
  cams: Record<number, CamRuntime>;
  mic: { stream: MediaStream | null; error: string | null; label: string };
  sessionId: string | null;
  recording: RecordingState | null;
  processing: { takeId: string; jobId: string } | null;
  lastTake: Take | null;
  previewCam: number | null;
  slateAt: number; // performance.now() of last slate, for the flash overlay
  prompterReady: string | null; // script id loaded in a prompter
  prompterShot: number | null;
  preflight: Preflight | null;
  listen: boolean;
  error: string | null;
}

export const DEFAULT_SETUP: StudioSetup = {
  layout: 2,
  cameras: [{ cam: 1, deviceId: null, label: 'CAM 1', look: 'natural', profile: 'rec709', correction: NO_CORRECTION }],
  mixer: DEFAULT_MIXER,
  prompterFollowsRecording: true,
};

export const useStudio = create<StudioState>(() => ({
  ready: false,
  permissionError: null,
  videoDevices: [],
  audioDevices: [],
  setup: DEFAULT_SETUP,
  cams: {},
  mic: { stream: null, error: null, label: '' },
  sessionId: null,
  recording: null,
  processing: null,
  lastTake: null,
  previewCam: null,
  slateAt: 0,
  prompterReady: null,
  prompterShot: null,
  preflight: null,
  listen: false,
  error: null,
}));

/** Meter values update ~30×/s, so they live in their own store. */
export const useLevels = create<{ peakDb: number; rmsDb: number; holdDb: number; lastClipAt: number; lastSignalAt: number }>(() => ({
  peakDb: -90,
  rmsDb: -90,
  holdDb: -90,
  lastClipAt: 0,
  lastSignalAt: 0,
}));

const set = useStudio.setState;
const get = useStudio.getState;

// ── Init / devices ───────────────────────────────────────────────────────────
let initPromise: Promise<void> | null = null;

export function initStudio() {
  initPromise ??= (async () => {
    try {
      // Device labels are only visible after permission; ask once for both.
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      s.getTracks().forEach((t) => t.stop());
    } catch (e) {
      set({ permissionError: `Camera/mic permission: ${(e as Error).message}` });
    }
    await refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', () => refreshDevices().then(applySetup));
    try {
      const setups = await api.setups();
      if (setups['Last setup']) set({ setup: normaliseSetup(setups['Last setup']) });
    } catch {
      /* first run */
    }
    api.preflight().then((p) => set({ preflight: p })).catch(() => {});
    prompterChannel.listen(onPrompterMsg);
    prompterChannel.postMessage({ type: 'ping' });
    await applySetup();
    set({ ready: true });
    meterLoop();
  })();
  return initPromise;
}

function normaliseSetup(s: StudioSetup): StudioSetup {
  return {
    ...DEFAULT_SETUP,
    ...s,
    mixer: { ...DEFAULT_MIXER, ...(s.mixer ?? {}) },
    cameras: (s.cameras?.length ? s.cameras : DEFAULT_SETUP.cameras).map((c) => ({ ...DEFAULT_SETUP.cameras[0], ...c, correction: { ...NO_CORRECTION, ...(c.correction ?? {}) } })),
  };
}

async function refreshDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  set({ videoDevices: all.filter((d) => d.kind === 'videoinput'), audioDevices: all.filter((d) => d.kind === 'audioinput') });
}

/** Open/close camera and mic streams so they match the setup. */
async function applySetup() {
  const { setup, videoDevices } = get();
  const used = new Set<number>();
  for (const c of setup.cameras) {
    used.add(c.cam);
    const deviceId = c.deviceId ?? videoDevices[c.cam - 1]?.deviceId ?? videoDevices[0]?.deviceId ?? null;
    const cur = get().cams[c.cam];
    const curId = cur?.stream?.getVideoTracks()[0]?.getSettings().deviceId;
    if (cur?.stream && curId === deviceId) continue;
    cur?.stream?.getTracks().forEach((t) => t.stop());
    if (!deviceId) {
      setCam(c.cam, { stream: null, error: 'No camera found' });
      continue;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        audio: false,
      });
      const st = stream.getVideoTracks()[0].getSettings();
      setCam(c.cam, { stream, error: null, width: st.width, height: st.height, fps: st.frameRate });
    } catch (e) {
      setCam(c.cam, { stream: null, error: (e as Error).message || 'Camera unavailable' });
    }
  }
  // close removed cameras
  for (const [k, v] of Object.entries(get().cams)) {
    if (!used.has(Number(k))) {
      v.stream?.getTracks().forEach((t) => t.stop());
      const next = { ...get().cams };
      delete next[Number(k)];
      set({ cams: next });
    }
  }
  await applyMic();
}

function setCam(cam: number, r: CamRuntime) {
  set({ cams: { ...get().cams, [cam]: r } });
}

async function applyMic() {
  const { setup, audioDevices, mic } = get();
  const want = setup.mixer.micDeviceId ?? audioDevices[0]?.deviceId ?? null;
  const curId = mic.stream?.getAudioTracks()[0]?.getSettings().deviceId;
  if (mic.stream && curId === want) {
    mic.stream.getAudioTracks().forEach((t) => (t.enabled = !setup.mixer.muted));
    rebuildMonitor();
    return;
  }
  mic.stream?.getTracks().forEach((t) => t.stop());
  if (!want) return set({ mic: { stream: null, error: 'No microphone found', label: '' } });
  try {
    // Raw capture: browser "voice" processing off, we do our own chain.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: want }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, sampleRate: 48000 },
    });
    stream.getAudioTracks().forEach((t) => (t.enabled = !setup.mixer.muted));
    set({ mic: { stream, error: null, label: stream.getAudioTracks()[0]?.label ?? 'Microphone' } });
    rebuildMonitor();
  } catch (e) {
    set({ mic: { stream: null, error: (e as Error).message || 'Microphone unavailable', label: '' } });
  }
}

// ── Setup edits (auto-saved as "Last setup") ─────────────────────────────────
let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function updateSetup(fn: (s: StudioSetup) => StudioSetup, reopen = false) {
  set({ setup: fn(get().setup) });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.saveSetup('Last setup', get().setup).catch(() => {}), 500);
  if (reopen) applySetup();
  else rebuildMonitor();
}

export function updateCamera(cam: number, patch: Partial<CameraConfig>) {
  updateSetup((s) => ({ ...s, cameras: s.cameras.map((c) => (c.cam === cam ? { ...c, ...patch } : c)) }), 'deviceId' in patch);
}

export function addCamera() {
  const s = get().setup;
  if (s.cameras.length >= 4) return;
  const cam = [1, 2, 3, 4].find((n) => !s.cameras.some((c) => c.cam === n))!;
  updateSetup((x) => ({ ...x, cameras: [...x.cameras, { ...DEFAULT_SETUP.cameras[0], cam, label: `CAM ${cam}`, deviceId: get().videoDevices[cam - 1]?.deviceId ?? null }] }), true);
}

export function removeCamera(cam: number) {
  updateSetup((s) => ({ ...s, cameras: s.cameras.filter((c) => c.cam !== cam) }), true);
}

export function updateMixer(patch: Partial<MixerSettings>) {
  updateSetup((s) => ({ ...s, mixer: { ...s.mixer, ...patch } }), 'micDeviceId' in patch || 'muted' in patch);
}

export async function loadSetup(setup: StudioSetup) {
  set({ setup: normaliseSetup(setup) });
  await applySetup();
  api.saveSetup('Last setup', get().setup).catch(() => {});
}

export function setSession(id: string | null) {
  set({ sessionId: id });
}

export function setPreviewCam(cam: number | null) {
  set({ previewCam: cam });
}

export function setListen(on: boolean) {
  set({ listen: on });
  rebuildMonitor();
}

// ── Auto Chart: white balance + exposure from the frame ──────────────────────
export function runAutoChart(cam: number, video: HTMLVideoElement) {
  const w = 160;
  const h = Math.round((video.videoHeight / video.videoWidth) * w) || 90;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(video, 0, 0, w, h);
  // Centre 60 %: hold a grey card / white sheet there for best results.
  const d = g.getImageData(Math.round(w * 0.2), Math.round(h * 0.2), Math.round(w * 0.6), Math.round(h * 0.6)).data;
  let r = 0,
    gg = 0,
    b = 0,
    n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
    if (l < 12 || l > 245) continue; // ignore crushed/clipped pixels
    r += d[i];
    gg += d[i + 1];
    b += d[i + 2];
    n++;
  }
  if (!n) return;
  updateCamera(cam, { correction: autoChart({ r: r / n, g: gg / n, b: b / n }) });
}

// ── Audio monitor + meter ────────────────────────────────────────────────────
let actx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let monitorNodes: AudioNode[] = [];

function rebuildMonitor() {
  const { mic, setup, listen } = get();
  monitorNodes.forEach((n) => n.disconnect());
  monitorNodes = [];
  if (!mic.stream) return;
  actx ??= new AudioContext({ sampleRate: 48000 });
  if (actx.state === 'suspended') actx.resume().catch(() => {});
  const src = actx.createMediaStreamSource(mic.stream);
  // Meter reads the raw input: that is what gets recorded, so clipping shows here.
  analyser = actx.createAnalyser();
  analyser.fftSize = 2048;
  src.connect(analyser);
  monitorNodes.push(src, analyser);
  if (!listen) return;
  // Headphone monitor approximates the processing applied to the take.
  const m = setup.mixer;
  let node: AudioNode = src;
  const chain = (n: AudioNode) => {
    node.connect(n);
    node = n;
    monitorNodes.push(n);
  };
  if (m.lowCut) {
    const hp = actx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 80;
    chain(hp);
  }
  for (const band of EQ_BANDS[m.eq]) {
    const f = actx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.f;
    f.gain.value = band.g;
    chain(f);
  }
  if (m.limiter) {
    const l = actx.createDynamicsCompressor();
    l.threshold.value = m.ceilingDb;
    l.ratio.value = 20;
    l.knee.value = 0;
    l.attack.value = 0.002;
    l.release.value = 0.05;
    chain(l);
  }
  node.connect(actx.destination);
}

let meterRunning = false;
function meterLoop() {
  if (meterRunning) return;
  meterRunning = true;
  const buf = new Float32Array(2048);
  let last = 0;
  const tick = (now: number) => {
    requestAnimationFrame(tick);
    if (!analyser || now - last < 33) return;
    last = now;
    analyser.getFloatTimeDomainData(buf);
    let peak = 0,
      sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = Math.abs(buf[i]);
      if (v > peak) peak = v;
      sum += buf[i] * buf[i];
    }
    const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -90);
    const peakDb = Math.max(-90, toDb(peak));
    const rmsDb = Math.max(-90, toDb(Math.sqrt(sum / buf.length)));
    const L = useLevels.getState();
    const holdDb = peakDb > L.holdDb ? peakDb : Math.max(peakDb, L.holdDb - 0.6);
    useLevels.setState({
      peakDb,
      rmsDb,
      holdDb,
      lastClipAt: peakDb >= -0.5 ? Date.now() : L.lastClipAt,
      lastSignalAt: rmsDb > -50 ? Date.now() : L.lastSignalAt,
    });
  };
  requestAnimationFrame(tick);
}

// ── Slate ────────────────────────────────────────────────────────────────────
/** Flash + 1 kHz beep: a visual and audible sync point, also logged as a marker. */
export function slate() {
  set({ slateAt: performance.now() });
  actx ??= new AudioContext();
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.frequency.value = 1000;
  g.gain.value = 0.3;
  o.connect(g).connect(actx.destination);
  o.start();
  o.stop(actx.currentTime + 0.12);
  addMarker({ kind: 'slate', label: 'slate' });
}

export function addMarker(m: Omit<TakeMarker, 't'>) {
  const r = get().recording;
  if (!r) return;
  const t = Math.round(((performance.now() - r.startedAt) / 1000) * 1000) / 1000;
  set({ recording: { ...r, markers: [...r.markers, { ...m, t }] } });
}

function onPrompterMsg(m: PrompterMsg) {
  if (m.type === 'ready') set({ prompterReady: m.scriptId });
  if (m.type === 'shot') {
    set({ prompterShot: m.shot });
    addMarker({ kind: 'shot', shot: m.shot });
  }
}

// ── Recording ────────────────────────────────────────────────────────────────
export function pickMime(): string {
  const prefs = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return prefs.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? 'video/webm';
}

interface Active {
  recorders: { cam: number; rec: MediaRecorder; queue: Blob[]; seq: number; uploading: Promise<void>; stopped: Promise<void> }[];
  extraTracks: MediaStreamTrack[];
}
let active: Active | null = null;

export async function startRecording() {
  const s = get();
  if (s.recording || !s.sessionId) return;
  const cams = s.setup.cameras.filter((c) => s.cams[c.cam]?.stream);
  if (!cams.length) throw new Error('No camera is live');
  const mime = pickMime();
  const wallStart = new Date().toISOString();
  const take = await api.createTake({
    session_id: s.sessionId,
    mime,
    cams: cams.map((c) => ({ cam: c.cam, label: `${c.label} · ${s.videoDevices.find((d) => d.deviceId === (s.cams[c.cam].stream!.getVideoTracks()[0].getSettings().deviceId))?.label ?? 'camera'}` })),
    settings: { mixer: s.setup.mixer, cameras: s.setup.cameras, layout: s.setup.layout },
    started_at: wallStart,
  });

  const extraTracks: MediaStreamTrack[] = [];
  const recorders: Active['recorders'] = cams.map((c) => {
    const tracks = [...s.cams[c.cam].stream!.getVideoTracks()];
    // Every ISO file carries the mic as synced scratch audio.
    const micTrack = s.mic.stream?.getAudioTracks()[0]?.clone();
    if (micTrack) {
      micTrack.enabled = !s.setup.mixer.muted;
      tracks.push(micTrack);
      extraTracks.push(micTrack);
    }
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: 12_000_000, audioBitsPerSecond: 192_000 });
    const r = { cam: c.cam, rec, queue: [] as Blob[], seq: 0, uploading: Promise.resolve(), stopped: Promise.resolve() };
    r.stopped = new Promise<void>((res) => rec.addEventListener('stop', () => res(), { once: true }));
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      const seq = r.seq++;
      // Chunks upload strictly in order.
      r.uploading = r.uploading.then(() => uploadChunk(take.id, c.cam, seq, e.data));
    };
    return r;
  });

  active = { recorders, extraTracks };
  set({ recording: { takeId: take.id, startedAt: performance.now(), wallStart, markers: [], bytes: 0, uploadErrors: 0 }, lastTake: null, error: null });
  recorders.forEach((r) => r.rec.start(1000));
  if (s.setup.prompterFollowsRecording) prompterChannel.postMessage({ type: 'rec', on: true } satisfies PrompterMsg);
}

async function uploadChunk(takeId: string, cam: number, seq: number, blob: Blob) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await api.takeChunk(takeId, cam, seq, blob);
      const cur = get().recording;
      if (cur?.takeId === takeId) set({ recording: { ...cur, bytes: cur.bytes + blob.size } });
      void r;
      return;
    } catch {
      await new Promise((res) => setTimeout(res, 300 * (attempt + 1)));
    }
  }
  const cur = get().recording;
  if (cur) set({ recording: { ...cur, uploadErrors: cur.uploadErrors + 1 } });
}

export async function stopRecording() {
  const r = get().recording;
  if (!r || !active) return;
  const a = active;
  active = null;
  const duration = (performance.now() - r.startedAt) / 1000;
  prompterChannel.postMessage({ type: 'rec', on: false } satisfies PrompterMsg);
  a.recorders.forEach((x) => x.rec.state !== 'inactive' && x.rec.stop());
  await Promise.all(a.recorders.map((x) => x.stopped));
  await Promise.all(a.recorders.map((x) => x.uploading));
  a.extraTracks.forEach((t) => t.stop());
  const markers = get().recording?.markers ?? r.markers;
  set({ recording: null });
  const { job } = await api.finishTake(r.takeId, duration, markers);
  set({ processing: { takeId: r.takeId, jobId: job.id } });
}

export function setProcessingDone(take: Take | null) {
  set({ processing: null, lastTake: take });
}

export function recordingElapsed(): number {
  const r = get().recording;
  return r ? (performance.now() - r.startedAt) / 1000 : 0;
}

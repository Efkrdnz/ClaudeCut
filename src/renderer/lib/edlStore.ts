/**
 * Timeline editing state: the EDL, undo/redo history, selection, playhead, tool and zoom.
 * Drags update a transient copy (`live`) and commit once on release, so one drag = one undo step.
 */
import { create } from 'zustand';
import type { Edl } from '@shared/edl';
import { api } from './api';

export type Tool = 'select' | 'razor' | 'ripple' | 'slip' | 'hand' | 'zoom' | 'text';

interface HistoryEntry {
  edl: Edl;
  label: string;
}

interface EdlState {
  timelineId: string | null;
  edl: Edl | null; // committed
  live: Edl | null; // what's drawn (committed or mid-drag)
  past: HistoryEntry[];
  future: HistoryEntry[];
  selection: string[];
  playhead: number;
  playing: boolean;
  zoom: number; // px per second
  tool: Tool;
  saving: boolean;
  savedAt: number;
  error: string | null;
}

export const useEdl = create<EdlState>(() => ({
  timelineId: null,
  edl: null,
  live: null,
  past: [],
  future: [],
  selection: [],
  playhead: 0,
  playing: false,
  zoom: 60,
  tool: 'select',
  saving: false,
  savedAt: 0,
  error: null,
}));

const set = useEdl.setState;
const get = useEdl.getState;

export function loadEdl(timelineId: string, edl: Edl) {
  if (get().timelineId === timelineId && get().edl) return;
  set({ timelineId, edl, live: edl, past: [], future: [], selection: [], playhead: 0, playing: false, error: null });
}

export function unloadEdl() {
  flushSave();
  set({ timelineId: null, edl: null, live: null, past: [], future: [], selection: [] });
}

/** Commit an edit as one undo step. */
export function apply(fn: (e: Edl) => Edl, label = 'Edit') {
  const { edl, past } = get();
  if (!edl) return;
  const next = fn(edl);
  if (next === edl) return set({ live: edl });
  set({ edl: next, live: next, past: [...past.slice(-199), { edl, label }], future: [] });
  scheduleSave();
}

/** Show an in-progress change without touching history. */
export function preview(fn: (e: Edl) => Edl) {
  const { edl } = get();
  if (edl) set({ live: fn(edl) });
}
export function cancelPreview() {
  set({ live: get().edl });
}

export function undo() {
  const { past, edl, future } = get();
  const prev = past[past.length - 1];
  if (!prev || !edl) return;
  set({ edl: prev.edl, live: prev.edl, past: past.slice(0, -1), future: [{ edl, label: prev.label }, ...future], selection: [] });
  scheduleSave();
}
export function redo() {
  const { past, edl, future } = get();
  const next = future[0];
  if (!next || !edl) return;
  set({ edl: next.edl, live: next.edl, past: [...past, { edl, label: next.label }], future: future.slice(1), selection: [] });
  scheduleSave();
}

export const undoLabel = () => get().past[get().past.length - 1]?.label ?? null;
export const redoLabel = () => get().future[0]?.label ?? null;

export function select(ids: string[], additive = false) {
  const cur = get().selection;
  set({ selection: additive ? [...new Set([...cur, ...ids])].filter((id) => !(cur.includes(id) && ids.includes(id) && ids.length === 1)) : ids });
}
export const setTool = (tool: Tool) => set({ tool });
export const setZoom = (zoom: number) => set({ zoom: Math.max(8, Math.min(600, zoom)) });
export const setPlayhead = (t: number) => set({ playhead: Math.max(0, t) });
export const setPlaying = (playing: boolean) => set({ playing });

// ── Autosave ─────────────────────────────────────────────────────────────────
let timer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(flushSave, 700);
}
export async function flushSave() {
  clearTimeout(timer);
  const { timelineId, edl } = get();
  if (!timelineId || !edl) return;
  set({ saving: true });
  try {
    await api.saveEdl(timelineId, edl);
    set({ saving: false, savedAt: Date.now(), error: null });
  } catch (e) {
    set({ saving: false, error: (e as Error).message });
  }
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', () => void flushSave());

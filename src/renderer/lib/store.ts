import { create } from 'zustand';
import type { ModuleId } from '@shared/types';

export type PaneKey = 'left' | 'middle' | 'right';

export type AppMode = 'editor' | 'studio';

interface UiState {
  mode: AppMode; // editor = just the video editor; studio = the full reel workflow
  setMode(m: AppMode): void;
  brandId: string | null; // null = all brands
  projectId: string | null;
  focusedPane: PaneKey;
  selectedSwipeId: string | null;
  selectedBrandId: string | null; // brand open in the Brand module
  selectedScriptId: string | null;
  selectedTimelineId: string | null;
  selectedPlanId: string | null; // a video plan open instead of the sequence ('new' = the new-plan form)
  selectPlan(id: string | null): void;
  selectScript(id: string | null): void;
  selectTimeline(id: string | null): void;
  setBrand(id: string | null): void;
  setProject(id: string | null): void;
  focus(p: PaneKey): void;
  selectSwipe(id: string | null): void;
  openBrand(id: string | null): void;
  /**
   * Show a module. If it is already in a pane, focus that pane. Otherwise it replaces the focused
   * pane, or, with `besides`, a pane other than that one (so a list can open its editor next to it).
   */
  openModule: (m: ModuleId, opts?: { besides?: PaneKey }) => void;
  _setOpenModule(fn: (m: ModuleId, opts?: { besides?: PaneKey }) => void): void;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('ark.ui') ?? '{}');
  } catch {
    return {};
  }
})();

export const useUi = create<UiState>((set, get) => ({
  mode: saved.mode === 'studio' ? 'studio' : 'editor',
  setMode: (mode) => set({ mode }),
  brandId: saved.brandId ?? null,
  projectId: saved.projectId ?? null,
  focusedPane: 'middle',
  selectedSwipeId: null,
  selectedBrandId: null,
  selectedScriptId: saved.selectedScriptId ?? null,
  selectedTimelineId: saved.selectedTimelineId ?? null,
  selectScript: (selectedScriptId) => set({ selectedScriptId }),
  selectTimeline: (selectedTimelineId) => set({ selectedTimelineId, selectedPlanId: null }),
  selectedPlanId: saved.selectedPlanId ?? null,
  selectPlan: (selectedPlanId) => set({ selectedPlanId }),
  setBrand: (brandId) => set({ brandId }),
  setProject: (projectId) => set({ projectId, selectedPlanId: null }),
  focus: (focusedPane) => set({ focusedPane }),
  selectSwipe: (selectedSwipeId) => set({ selectedSwipeId }),
  openBrand: (selectedBrandId) => set({ selectedBrandId }),
  openModule: () => {},
  _setOpenModule: (fn) => set({ openModule: fn }),
}));

useUi.subscribe((s) => {
  try {
    localStorage.setItem('ark.ui', JSON.stringify({ mode: s.mode, brandId: s.brandId, projectId: s.projectId, selectedScriptId: s.selectedScriptId, selectedTimelineId: s.selectedTimelineId, selectedPlanId: s.selectedPlanId === 'new' ? null : s.selectedPlanId }));
  } catch {
    /* ignore */
  }
});

export const fmtCount = (n?: number) =>
  n == null ? '–' : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

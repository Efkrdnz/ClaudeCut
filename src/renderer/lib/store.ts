import { create } from 'zustand';
import type { ModuleId } from '@shared/types';

export type PaneKey = 'left' | 'middle' | 'right';

interface UiState {
  brandId: string | null; // null = all brands
  projectId: string | null;
  focusedPane: PaneKey;
  selectedSwipeId: string | null;
  selectedBrandId: string | null; // brand open in the Brand module
  setBrand(id: string | null): void;
  setProject(id: string | null): void;
  focus(p: PaneKey): void;
  selectSwipe(id: string | null): void;
  openBrand(id: string | null): void;
  /** Sidebar click: show a module in the focused pane (set by Workspace) */
  openModule: (m: ModuleId) => void;
  _setOpenModule(fn: (m: ModuleId) => void): void;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('ark.ui') ?? '{}');
  } catch {
    return {};
  }
})();

export const useUi = create<UiState>((set, get) => ({
  brandId: saved.brandId ?? null,
  projectId: saved.projectId ?? null,
  focusedPane: 'middle',
  selectedSwipeId: null,
  selectedBrandId: null,
  setBrand: (brandId) => set({ brandId }),
  setProject: (projectId) => set({ projectId }),
  focus: (focusedPane) => set({ focusedPane }),
  selectSwipe: (selectedSwipeId) => set({ selectedSwipeId }),
  openBrand: (selectedBrandId) => set({ selectedBrandId }),
  openModule: () => {},
  _setOpenModule: (fn) => set({ openModule: fn }),
}));

useUi.subscribe((s) => {
  try {
    localStorage.setItem('ark.ui', JSON.stringify({ brandId: s.brandId, projectId: s.projectId }));
  } catch {
    /* ignore */
  }
});

export const fmtCount = (n?: number) =>
  n == null ? '–' : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

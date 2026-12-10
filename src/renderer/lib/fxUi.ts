import { create } from 'zustand';
import type { Region } from '@shared/fx';

/** Region drawing on the preview (for "make the towers blink"). */
export const useFxUi = create<{ drawing: boolean; region: Region | null; prompt: string }>(() => ({ drawing: false, region: null, prompt: '' }));
export const startDrawing = (prompt: string) => useFxUi.setState({ drawing: true, prompt });
export const stopDrawing = () => useFxUi.setState({ drawing: false });
export const setRegion = (region: Region | null) => useFxUi.setState({ region });

/** Crop mode on the preview: the clip shows uncropped at a frozen scale so its edges can be dragged. */
type Crop = { l: number; t: number; r: number; b: number };
export const useCropUi = create<{ id: string | null; kv: number; c0: Crop }>(() => ({ id: null, kv: 1, c0: { l: 0, t: 0, r: 0, b: 0 } }));
export const startCrop = (id: string, kv: number, c0: Crop) => useCropUi.setState({ id, kv, c0 });
export const stopCrop = () => useCropUi.setState({ id: null });

/** Drawing a garbage-matte shape on the preview for a clip. */
type MatteKind = 'rect' | 'ellipse' | 'poly';
type MatteMode = 'keep' | 'remove' | 'protect';
// `editing`: the clip whose matte points can be dragged on the preview
export const useMatteUi = create<{ clipId: string | null; kind: MatteKind; mode: MatteMode; editing: string | null }>(() => ({ clipId: null, kind: 'rect', mode: 'keep', editing: null }));
export const editMatte = (clipId: string | null) => useMatteUi.setState({ editing: clipId });
export const startMatte = (clipId: string, kind: MatteKind, mode: MatteMode) => useMatteUi.setState({ clipId, kind, mode, editing: null });
export const stopMatte = () => useMatteUi.setState({ clipId: null });

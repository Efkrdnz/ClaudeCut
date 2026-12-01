import { create } from 'zustand';
import type { Region } from '@shared/fx';

/** Region drawing on the preview (for "make the towers blink"). */
export const useFxUi = create<{ drawing: boolean; region: Region | null; prompt: string }>(() => ({ drawing: false, region: null, prompt: '' }));
export const startDrawing = (prompt: string) => useFxUi.setState({ drawing: true, prompt });
export const stopDrawing = () => useFxUi.setState({ drawing: false });
export const setRegion = (region: Region | null) => useFxUi.setState({ region });

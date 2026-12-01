import type { ModuleId } from '@shared/types';
import type { ComponentType } from 'react';
import { SwipeModule } from '../modules/swipe/SwipeModule';
import { SwipeLibrary } from '../modules/library/SwipeLibrary';
import { BrandModule } from '../modules/brand/BrandModule';
import { Placeholder } from '../modules/Placeholder';

export interface ModuleDef {
  id: ModuleId;
  label: string;
  component: ComponentType;
}

const soon = (label: string, slice: number, what: string) => () => <Placeholder label={label} slice={slice} what={what} />;

export const MODULES: ModuleDef[] = [
  { id: 'library', label: 'Library', component: SwipeLibrary },
  { id: 'swipe', label: 'Viral Studio', component: SwipeModule },
  { id: 'brand', label: 'Brand', component: BrandModule },
  { id: 'scripts', label: 'Scripts', component: soon('Scripts', 3, 'Script library, editor, Hook Bank and "Adapt to my topic".') },
  { id: 'timeline', label: 'Timeline', component: soon('Timeline', 5, 'Lanes G1–A3, preview, tools, export.') },
  { id: 'studio', label: 'Studio', component: soon('Studio', 4, 'Multiview recorder, mixer and preflight.') },
  { id: 'teleprompter', label: 'Teleprompter', component: soon('Teleprompter', 4, 'Mirrored, shot-aware scroller.') },
  { id: 'filmqueue', label: 'Film Queue', component: soon('Film Queue', 4, 'Scripts waiting to be filmed, or generated with HeyGen.') },
  { id: 'atem', label: 'ATEM', component: soon('ATEM', 4, 'ATEM program feed as a camera source.') },
  { id: 'intake', label: 'Intake', component: soon('Intake', 8, 'Watch folder that ingests new clips.') },
  { id: 'autocut', label: 'AutoCut', component: soon('AutoCut', 5, 'Claude edits raw takes to the swipe’s pacing.') },
  { id: 'thumbnail', label: 'Thumbnail', component: soon('Thumbnail', 8, 'Cover frames and templates.') },
  { id: 'deliver', label: 'Deliver', component: soon('Deliver', 7, 'Publish or schedule, always with confirmation.') },
  { id: 'avatar', label: 'Avatar', component: soon('Avatar', 6, 'HeyGen avatars and voices.') },
  { id: 'whiteboard', label: 'Whiteboard', component: soon('Whiteboard', 8, 'Plan reels visually.') },
];

export const moduleById = (id: ModuleId) => MODULES.find((m) => m.id === id) ?? MODULES[0];

import type { ModuleId } from '@shared/types';
import type { ComponentType } from 'react';
import { SwipeModule } from '../modules/swipe/SwipeModule';
import { SwipeLibrary } from '../modules/library/SwipeLibrary';
import { BrandModule } from '../modules/brand/BrandModule';
import { Placeholder } from '../modules/Placeholder';
import { ScriptLibrary } from '../modules/scripts/ScriptLibrary';
import { ScriptEditor } from '../modules/scripts/ScriptEditor';
import { FilmQueue, TimelineModule } from '../modules/timeline/TimelineList';
import { StudioModule } from '../modules/studio/StudioModule';
import { TeleprompterModule } from '../modules/teleprompter/TeleprompterModule';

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
  { id: 'scripts', label: 'Scripts', component: ScriptLibrary },
  { id: 'script', label: 'Script Editor', component: ScriptEditor },
  { id: 'timeline', label: 'Timeline', component: TimelineModule },
  { id: 'studio', label: 'Studio', component: StudioModule },
  { id: 'teleprompter', label: 'Teleprompter', component: TeleprompterModule },
  { id: 'filmqueue', label: 'Film Queue', component: FilmQueue },
  { id: 'atem', label: 'ATEM', component: soon('ATEM', 8, 'ATEM switcher control (cuts, macros). Today: pick “Blackmagic Design” as a camera source in Studio to record the program feed.') },
  { id: 'intake', label: 'Intake', component: soon('Intake', 8, 'Watch folder that ingests new clips.') },
  { id: 'autocut', label: 'AutoCut', component: soon('AutoCut', 5, 'Claude edits raw takes to the swipe’s pacing.') },
  { id: 'thumbnail', label: 'Thumbnail', component: soon('Thumbnail', 8, 'Cover frames and templates.') },
  { id: 'deliver', label: 'Deliver', component: soon('Deliver', 7, 'Publish or schedule, always with confirmation.') },
  { id: 'avatar', label: 'Avatar', component: soon('Avatar', 6, 'HeyGen avatars and voices.') },
  { id: 'whiteboard', label: 'Whiteboard', component: soon('Whiteboard', 8, 'Plan reels visually.') },
];

export const moduleById = (id: ModuleId) => MODULES.find((m) => m.id === id) ?? MODULES[0];

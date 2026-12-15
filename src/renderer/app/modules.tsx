import type { ModuleId } from '@shared/types';
import { lazy, type ComponentType } from 'react';
import { Placeholder } from '../modules/Placeholder';
import { FilmQueue, TimelineModule } from '../modules/timeline/TimelineList';

// Studio-mode modules load when first opened (the editor, which most sessions use, doesn't pay for them)
const later = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const SwipeLibrary = later(() => import('../modules/library/SwipeLibrary'), 'SwipeLibrary');
const SwipeModule = later(() => import('../modules/swipe/SwipeModule'), 'SwipeModule');
const BrandModule = later(() => import('../modules/brand/BrandModule'), 'BrandModule');
const ScriptLibrary = later(() => import('../modules/scripts/ScriptLibrary'), 'ScriptLibrary');
const ScriptEditor = later(() => import('../modules/scripts/ScriptEditor'), 'ScriptEditor');
const StudioModule = later(() => import('../modules/studio/StudioModule'), 'StudioModule');
const TeleprompterModule = later(() => import('../modules/teleprompter/TeleprompterModule'), 'TeleprompterModule');
const AvatarModule = later(() => import('../modules/avatar/HeyGen'), 'AvatarModule');
const DeliverModule = later(() => import('../modules/deliver/DeliverModule'), 'DeliverModule');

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
  { id: 'autocut', label: 'AutoCut', component: TimelineModule },
  { id: 'thumbnail', label: 'Thumbnail', component: soon('Thumbnail', 8, 'Cover frames and templates.') },
  { id: 'deliver', label: 'Deliver', component: DeliverModule },
  { id: 'avatar', label: 'Avatar', component: AvatarModule },
  { id: 'whiteboard', label: 'Whiteboard', component: soon('Whiteboard', 8, 'Plan reels visually.') },
];

export const moduleById = (id: ModuleId) => MODULES.find((m) => m.id === id) ?? MODULES[0];

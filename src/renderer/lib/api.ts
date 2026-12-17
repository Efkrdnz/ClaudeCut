import type { PlanInput, VideoPlan } from '@shared/plan';
import type { Preset, PresetKind } from '@shared/presets';
import type { FishModel, FishVoice } from '@shared/tts';
import type { Connection, ExportListItem, Platform, Post, PostOptions, Asset, AssetKind, AutoCutReport, ExportRow, Brand, Hook, Job, Preflight, StudioSetup, Take, TakeMarker, Project, ProviderStatus, Script, Session, Swipe, TimelineRow, UsageSummary, VideoType, VoiceCheckResult } from '@shared/types';

export interface HgAvatar {
  id: string;
  name: string;
  kind: 'avatar' | 'talking_photo';
  previewImage: string | null;
  previewVideo: string | null;
  gender: string | null;
}
export interface HgVoice {
  id: string;
  name: string;
  language: string;
  gender: string | null;
  preview: string | null;
  supportPause: boolean;
}
export interface HgDefaults {
  avatar_id: string;
  voice_id: string;
  speed: number;
  background: string;
}

declare global {
  interface Window {
    ark?: {
      token: string;
      platform: string;
      pathForFile(f: File): string;
      showItemInFolder?(path: string): void;
      openFolder?(path: string): Promise<void>;
      updates?: {
        state(): Promise<import('@shared/update').UpdateState>;
        check(): Promise<import('@shared/update').UpdateState>;
        install(): Promise<void>;
        onStatus(fn: (s: import('@shared/update').UpdateState) => void): () => void;
      };
    };
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (window.ark?.token) headers['x-ark-token'] = window.ark.token;
  if (body instanceof Blob) headers['content-type'] = 'application/octet-stream';
  else if (!(body instanceof FormData) && body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body instanceof FormData || body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any).error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  status: () => req<ProviderStatus>('GET', '/api/status'),
  usage: () => req<UsageSummary>('GET', '/api/usage'),
  setBudget: (budget: number) => req<UsageSummary>('PUT', '/api/usage/budget', { budget }),
  job: (id: string) => req<Job>('GET', `/api/jobs/${id}`),

  brands: () => req<Brand[]>('GET', '/api/brands'),
  createBrand: (b: Partial<Brand> & { name: string }) => req<Brand>('POST', '/api/brands', b),
  updateBrand: (id: string, b: Partial<Brand>) => req<Brand>('PUT', `/api/brands/${id}`, b),
  deleteBrand: (id: string) => req('DELETE', `/api/brands/${id}`),
  voiceCheck: (id: string, script: string) => req<VoiceCheckResult>('POST', `/api/brands/${id}/voice-check`, { script }),

  projects: () => req<Project[]>('GET', '/api/projects'),
  createProject: (name: string, brand_id: string | null) => req<Project>('POST', '/api/projects', { name, brand_id }),
  updateProject: (id: string, p: Partial<Project>) => req<Project>('PUT', `/api/projects/${id}`, p),
  deleteProject: (id: string) => req<{ ok: boolean; files: number }>('DELETE', `/api/projects/${id}`),

  swipes: (brand?: string | null, q?: string) => {
    const p = new URLSearchParams();
    if (brand) p.set('brand', brand);
    if (q) p.set('q', q);
    return req<Swipe[]>('GET', `/api/swipes?${p}`);
  },
  swipe: (id: string) => req<Swipe>('GET', `/api/swipes/${id}`),
  analyzeUrl: (url: string, brand_id: string | null) => req<{ id: string; job: Job }>('POST', '/api/swipes', { url, brand_id }),
  analyzeFile: (file: File, brand_id: string | null) => {
    // In Electron we know the file's path: copy on disk instead of uploading through HTTP.
    const p = window.ark?.pathForFile(file);
    if (p) return req<{ id: string; job: Job }>('POST', '/api/swipes/from-path', { path: p, brand_id });
    const fd = new FormData();
    if (brand_id) fd.append('brand_id', brand_id);
    fd.append('file', file);
    return req<{ id: string; job: Job }>('POST', '/api/swipes/upload', fd);
  },
  reanalyze: (id: string, threshold?: number) => req<{ id: string; job: Job }>('POST', `/api/swipes/${id}/reanalyze`, { threshold }),
  patchSwipe: (id: string, p: Partial<Swipe>) => req<Swipe>('PATCH', `/api/swipes/${id}`, p),
  deleteSwipe: (id: string) => req('DELETE', `/api/swipes/${id}`),

  scripts: (brand?: string | null, q?: string) => {
    const p = new URLSearchParams();
    if (brand) p.set('brand', brand);
    if (q) p.set('q', q);
    return req<Script[]>('GET', `/api/scripts?${p}`);
  },
  script: (id: string) => req<Script>('GET', `/api/scripts/${id}`),
  createScript: (s: Partial<Script>) => req<Script>('POST', '/api/scripts', s),
  patchScript: (id: string, s: Partial<Script>) => req<Script>('PATCH', `/api/scripts/${id}`, s),
  deleteScript: (id: string) => req('DELETE', `/api/scripts/${id}`),
  duplicateScript: (id: string) => req<Script>('POST', `/api/scripts/${id}/duplicate`),
  adapt: (b: { swipe_id: string; topic: string; brand_id: string | null; notes?: string; script_id?: string | null; type?: VideoType }) =>
    req<{ job: Job }>('POST', '/api/scripts/adapt', b),
  filmScript: (id: string, project_id: string, mode: 'film' | 'heygen' = 'film') =>
    req<{ session_id: string; timeline: TimelineRow }>('POST', `/api/scripts/${id}/film`, { project_id, mode }),

  hooks: (brand?: string | null) => req<Hook[]>('GET', `/api/hooks${brand ? `?brand=${brand}` : ''}`),
  saveHook: (text: string, brand_id: string | null) => req<Hook>('POST', '/api/hooks', { text, brand_id }),
  deleteHook: (id: string) => req('DELETE', `/api/hooks/${id}`),

  sessions: () => req<Session[]>('GET', '/api/sessions'),
  setSessionMode: (id: string, mode: 'film' | 'heygen') => req('PATCH', `/api/sessions/${id}`, { mode }),

  providers: () =>
    req<{
      canStore: boolean;
      providers: { provider: 'google' | 'meta' | 'tiktok'; platforms: Platform[]; credentials: { name: string; source: string }[]; configured: boolean; guide: string[]; redirect: string }[];
    }>('GET', '/api/connections/providers'),
  connections: (brand?: string | null) => req<Connection[]>('GET', `/api/connections${brand !== undefined ? `?brand=${brand ?? ''}` : ''}`),
  startConnect: (provider: string, brand_id: string | null) => req<{ authUrl: string; state: string; redirect: string }>('POST', `/api/connections/${provider}/start`, { brand_id }),
  connectAttempt: (state: string) => req<{ status: 'waiting' | 'done' | 'error'; accounts: string[]; error: string | null }>('GET', `/api/connections/attempt/${state}`),
  connectMetaToken: (brand_id: string | null, token: string) => req<{ accounts: string[] }>('POST', '/api/connections/meta/token', { brand_id, token }),
  tiktokOptions: (id: string) => req<{ privacy: string[]; maxDurationSec: number | null; commentDisabled: boolean; duetDisabled: boolean; stitchDisabled: boolean }>('GET', `/api/connections/${id}/tiktok`),
  deleteConnection: (id: string) => req('DELETE', `/api/connections/${id}`),
  exports: () => req<ExportListItem[]>('GET', '/api/exports'),
  writeCaption: (export_id: string, brand_id: string | null, platforms: Platform[]) =>
    req<{ caption: string; hashtags: string[]; youtube_title: string }>('POST', '/api/deliver/caption', { export_id, brand_id, platforms }),
  createPosts: (b: { export_id: string; brand_id: string | null; title: string; caption: string; scheduled_at: string | null; targets: { platform: Platform; connection_id: string | null; options: PostOptions }[] }) =>
    req<Post[]>('POST', '/api/posts', { ...b, confirm: true }),
  posts: (brand?: string | null) => req<Post[]>('GET', `/api/posts${brand ? `?brand=${brand}` : ''}`),
  retryPost: (id: string) => req('POST', `/api/posts/${id}/retry`),
  cancelPost: (id: string) => req('POST', `/api/posts/${id}/cancel`),
  secrets: () => req<{ canStore: boolean; keys: Record<string, 'env' | 'stored' | 'missing'> }>('GET', '/api/secrets'),
  saveSecret: (name: string, value: string) => req<{ ok: boolean }>('PUT', `/api/secrets/${name}`, { value }),
  deleteSecret: (name: string) => req('DELETE', `/api/secrets/${name}`),
  heygenStatus: () => req<{ connected: boolean; source: string; canStore: boolean; quota: number | null; error: string | null }>('GET', '/api/heygen/status'),
  heygenAvatars: (refresh = false) => req<HgAvatar[]>('GET', `/api/heygen/avatars${refresh ? '?refresh=1' : ''}`),
  heygenVoices: (refresh = false) => req<HgVoice[]>('GET', `/api/heygen/voices${refresh ? '?refresh=1' : ''}`),
  heygenDefaults: () => req<Record<string, HgDefaults>>('GET', '/api/heygen/defaults'),
  saveHeygenDefaults: (brand: string, d: HgDefaults) => req<Record<string, HgDefaults>>('PUT', '/api/heygen/defaults', { brand, ...d }),
  heygenGenerate: (b: { session_id: string; avatar_id: string; voice_id: string; speed: number; background: string }) =>
    req<{ take_id: string; video_id: string }>('POST', '/api/heygen/generate', { ...b, confirm: true }),
  session: (id: string) => req<Session>('GET', `/api/sessions/${id}`),

  preflight: () => req<Preflight>('GET', '/api/preflight'),
  setups: () => req<Record<string, StudioSetup>>('GET', '/api/setups'),
  saveSetup: (name: string, s: StudioSetup) => req<Record<string, StudioSetup>>('PUT', `/api/setups/${encodeURIComponent(name)}`, s),
  deleteSetup: (name: string) => req<Record<string, StudioSetup>>('DELETE', `/api/setups/${encodeURIComponent(name)}`),
  takes: (session: string) => req<Take[]>('GET', `/api/takes?session=${session}`),
  createTake: (b: { session_id: string; mime: string; cams: { cam: number; label: string }[]; settings: Record<string, unknown>; started_at: string }) =>
    req<Take>('POST', '/api/takes', b),
  takeChunk: (id: string, cam: number, seq: number, blob: Blob) => req<{ ok: boolean; bytes: number }>('POST', `/api/takes/${id}/chunk?cam=${cam}&seq=${seq}`, blob),
  finishTake: (id: string, duration: number, markers: TakeMarker[]) => req<{ job: Job }>('POST', `/api/takes/${id}/finish`, { duration, markers }),
  reprocessTake: (id: string, mixer?: Record<string, unknown>) => req<{ job: Job }>('POST', `/api/takes/${id}/reprocess`, { mixer }),
  deleteTake: (id: string) => req('DELETE', `/api/takes/${id}`),
  timeline: (id: string) =>
    req<{ id: string; name: string; project_id: string; session_id: string | null; script_id: string | null; takes: number; rec: boolean; edl: unknown; exports: ExportRow[] }>(
      'GET',
      `/api/timelines/${id}`,
    ),
  saveEdl: (id: string, edl: unknown) => req<{ ok: boolean; duration: number }>('PUT', `/api/timelines/${id}/edl`, { edl }),
  renameTimeline: (id: string, name: string) => req('PATCH', `/api/timelines/${id}`, { name }),
  createTimeline: (project_id: string, name: string, session_id?: string | null) => req<{ id: string }>('POST', '/api/timelines', { project_id, name, session_id }),
  timelineFromAsset: (project_id: string, asset_id: string, name?: string) => req<{ id: string; width: number; height: number }>('POST', '/api/timelines/from-asset', { project_id, asset_id, name }),
  deleteTimeline: (id: string) => req('DELETE', `/api/timelines/${id}`),
  vision: (refresh = false) =>
    req<{ gemini: boolean; bytes: number; parts?: { python: boolean; opencv: boolean; torch: boolean; sam2: boolean; model: boolean; finished: boolean }; dir: string; drive: string; free: number | null; pack: { installed: 'none' | 'lite' | 'full'; opencv: boolean; sam2: boolean; cuda: boolean; device: string; errors: string[]; backend: 'sam2' | 'opencv' | null } }>(
      'GET',
      `/api/vision${refresh ? '?refresh=1' : ''}`,
    ),
  installVision: (tier: 'lite' | 'full') => req<{ job: Job }>('POST', '/api/vision/install', { tier }),
  ai: () =>
    req<{ claude: { available: boolean; via: 'cli' | 'api' | 'none'; detail: string }; gemini: { key: 'env' | 'stored' | 'missing'; model: string }; fish: { key: 'env' | 'stored' | 'missing' }; canStore: boolean }>('GET', '/api/ai'),
  testAi: (provider: 'claude' | 'gemini' | 'fish') => req<{ ok: boolean; ms?: number; detail?: string; error?: string }>('POST', '/api/ai/test', { provider }),
  removeVision: () => req<{ freed: number }>('DELETE', '/api/vision/pack'),
  storage: () =>
    req<{ dataDir: string; total: number; free: number | null; items: { id: string; label: string; detail: string; path: string; bytes: number; cleanable: boolean }[] }>('GET', '/api/storage'),
  cleanStorage: (id: 'cache' | 'vision' | 'uv-cache') => req<{ freed: number }>('POST', '/api/storage/clean', { id }),
  editCommand: (
    id: string,
    b: { command: string; edl: unknown; playhead: number; selection: { start: number; end: number } | null; selectedIds?: string[]; plan?: unknown; history?: { role: 'user' | 'assistant'; text: string; status?: string; plan?: unknown }[] },
  ) => req<{ job: Job }>('POST', `/api/timelines/${id}/command`, b),
  chat: (id: string) => req<{ messages: unknown[] }>('GET', `/api/timelines/${id}/chat`),
  saveChat: (id: string, messages: unknown[]) => req<{ ok: boolean }>('PUT', `/api/timelines/${id}/chat`, { messages }),
  trackMatte: (b: { src: string; from: number; to: number; at: number; box: { x: number; y: number; w: number; h: number }; roto?: boolean }) => req<{ job: Job }>('POST', '/api/matte/track', b),
  keyColor: (src: string, t: number) => req<{ color: string | null }>('GET', `/api/media/keycolor?src=${encodeURIComponent(src)}&t=${t.toFixed(2)}`),
  flowProxy: (b: { src: string; from: number; to: number; minSpeed: number }) => req<{ job: Job }>('POST', '/api/media/flow', b),
  presets: (kind?: PresetKind) => req<Preset[]>('GET', `/api/presets${kind ? `?kind=${kind}` : ''}`),
  savePreset: (b: { kind: PresetKind; name: string; data: unknown; source?: 'user' | 'ai' }) => req<Preset>('POST', '/api/presets', b),
  patchPreset: (id: string, b: { name?: string; data?: unknown }) => req<Preset>('PATCH', `/api/presets/${id}`, b),
  deletePreset: (id: string) => req('DELETE', `/api/presets/${id}`),
  plans: (project: string) => req<{ id: string; name: string; updated_at: string; kind: string; shots: number; recorded: number; length: number }[]>('GET', `/api/plans?project=${encodeURIComponent(project)}`),
  plan: (id: string) => req<{ id: string; name: string; project_id: string; plan: VideoPlan }>('GET', `/api/plans/${id}`),
  savePlan: (id: string, b: { plan?: VideoPlan; name?: string }) => req('PUT', `/api/plans/${id}`, b),
  deletePlan: (id: string) => req('DELETE', `/api/plans/${id}`),
  createPlan: (project: string, input: PlanInput) => req<{ job: Job }>('POST', '/api/plans', { project, input }),
  revisePlan: (id: string, b: { change: string; input?: PlanInput; plan?: VideoPlan }) => req<{ job: Job }>('POST', `/api/plans/${id}/revise`, b),
  buildPlan: (id: string) => req<{ timelineId: string; missing: number }>('POST', `/api/plans/${id}/build`),
  tts: (b: { text: string; voice: string; style?: string; fishModel?: FishModel; project?: string | null; name?: string }) => req<{ job: Job }>('POST', '/api/tts', b),
  fishVoices: (o: { mine?: boolean; q?: string }) =>
    req<{ voices: FishVoice[] }>('GET', `/api/tts/fish/voices?${new URLSearchParams({ ...(o.mine ? { mine: '1' } : {}), ...(o.q ? { q: o.q } : {}) })}`),
  fishVoice: (ref: string) => req<{ voice: FishVoice }>('GET', `/api/tts/fish/voice?ref=${encodeURIComponent(ref)}`),
  fishDelete: (id: string) => req<{ ok: boolean }>('DELETE', `/api/tts/fish/voice/${id}`),
  fishClone: (b: { title: string; assetIds: string[]; texts?: string[] }) => req<{ job: Job }>('POST', '/api/tts/fish/clone', b),
  audioEvents: (b: { edl: unknown; event: 'beat' | 'downbeat' | 'hit' | 'drop'; from: number; to: number }) => req<{ job: Job }>('POST', '/api/timelines/audio-events', b),
  mgFollow: (b: { edl: unknown; from: number; to: number; at: number; box: { x: number; y: number; w: number; h: number } }) => req<{ job: Job }>('POST', '/api/mg/follow', b),
  aiGraphic: (b: { description: string; base?: { mg: unknown; duration: number } | null; w: number; h: number; save?: boolean }) => req<{ job: Job }>('POST', '/api/ai/graphic', b),
  aiTransition: (b: { description: string; base?: { def: unknown; duration: number } | null; save?: boolean }) => req<{ job: Job }>('POST', '/api/ai/transition', b),
  cleanupSources: (edl: unknown, words = true) => req<{ job: Job }>('POST', '/api/timelines/cleanup-sources', { edl, words }),
  timelineWords: (edl: unknown) => req<{ words: { w: string; start: number; end: number }[]; source: string }>('POST', '/api/timelines/words', { edl }),
  autocut: (id: string, useClaude = true) => req<{ job: Job }>('POST', `/api/timelines/${id}/autocut`, { useClaude }),
  exportTimeline: (id: string) => req<{ job: Job }>('POST', `/api/timelines/${id}/export`),
  assets: (kind?: string, project?: string | null) => {
    const q = new URLSearchParams({ ...(kind ? { kind } : {}), ...(project ? { project } : {}) }).toString();
    return req<Asset[]>('GET', `/api/assets${q ? `?${q}` : ''}`);
  },
  /** Leave out the kind to let ARK tell from the file. Give a project to file it in that project's media. */
  uploadAsset: (file: File, kind?: AssetKind, project?: string | null) => {
    const fd = new FormData();
    if (kind) fd.append('kind', kind);
    fd.append('file', file);
    return req<Asset>('POST', `/api/assets/upload${project ? `?project=${project}` : ''}`, fd);
  },
  patchAsset: (id: string, p: { name?: string; note?: string; kind?: AssetKind }) => req<Asset>('PATCH', `/api/assets/${id}`, p),
  deleteAsset: (id: string) => req('DELETE', `/api/assets/${id}`),
  peaks: (src: string) => req<{ rate: number; peaks: number[] }>('GET', `/api/media/peaks?src=${encodeURIComponent(src)}`),
  timelines: (project?: string) => req<TimelineRow[]>('GET', `/api/timelines${project ? `?project=${project}` : ''}`),
};

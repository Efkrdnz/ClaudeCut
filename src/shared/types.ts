// Types shared between the server and the renderer.

export type ShotType = 'talking_head' | 'screen_recording' | 'broll' | 'text_card' | 'product' | 'other';
export type ShotRole = 'hook' | 'setup' | 'payoff' | 'cta';

export const SHOT_TYPE_LABEL: Record<ShotType, string> = {
  talking_head: 'talking head',
  screen_recording: 'screen recording',
  broll: 'b-roll',
  text_card: 'text card',
  product: 'product',
  other: 'other',
};

export const ROLE_LABEL: Record<ShotRole, string> = {
  hook: 'Hook',
  setup: 'Setup',
  payoff: 'Payoff',
  cta: 'Call to action',
};

export interface Shot {
  index: number;
  start: number;
  end: number;
  duration: number;
  type: ShotType;
  role: ShotRole;
  words: string;
  onscreen_text: string;
  notes: string;
  keyframe?: string; // media URL path
}

export interface SwipeStats {
  duration: number;
  shots: number;
  avgShot: number;
  cutsPerMin: number;
  wordsPerSec: number;
  words: number;
}

export interface Word {
  w: string;
  start: number;
  end: number;
}

export interface Transcript {
  text: string;
  words: Word[];
  source: 'whisper.cpp' | 'gemini' | 'none';
}

export interface Brand {
  id: string;
  name: string;
  slug: string;
  logo: string | null; // short text/emoji mark or media URL
  voice_md: string;
  colors: { primary: string; accent: string };
  fonts: { heading: string; body: string };
}

export interface Project {
  id: string;
  name: string;
  brand_id: string | null;
  layout: PaneLayout;
}

export type ModuleId =
  | 'swipe'
  | 'scripts'
  | 'script'
  | 'timeline'
  | 'studio'
  | 'teleprompter'
  | 'library'
  | 'brand'
  | 'filmqueue'
  | 'intake'
  | 'autocut'
  | 'thumbnail'
  | 'deliver'
  | 'avatar'
  | 'whiteboard'
  | 'viral'
  | 'atem';

export interface PaneLayout {
  left: ModuleId;
  middle: ModuleId;
  right: ModuleId;
  collapsed: boolean;
}

export const DEFAULT_LAYOUT: PaneLayout = { left: 'library', middle: 'swipe', right: 'brand', collapsed: false };

export interface Swipe {
  id: string;
  kit_id: string;
  url: string | null;
  title: string;
  creator: string | null;
  folder: string;
  tags: string[];
  bookmarked: boolean;
  brand_id: string | null;
  status: 'pending' | 'analyzing' | 'ready' | 'error';
  error: string | null;
  video: string | null; // media URL
  thumb: string | null;
  stats: SwipeStats | null;
  shots: Shot[];
  transcript: Transcript | null;
  meta: { views?: number; likes?: number; comments?: number; classifier?: string };
  created_at: string;
}

export interface Job {
  id: string;
  kind: string;
  status: 'running' | 'done' | 'error';
  step: string;
  progress: number; // 0..1
  error?: string;
  result?: unknown;
}

export interface UsageSummary {
  used: number;
  budget: number;
  byProvider: Record<string, number>;
}

export interface VoiceCheckResult {
  score: number;
  summary: string;
  rewrites: { original: string; rewrite: string; reason: string }[];
}

export interface ProviderStatus {
  claude: { available: boolean; via: 'cli' | 'api' | 'none'; detail: string };
  gemini: { available: boolean; model: string };
  whisper: { available: boolean; detail: string };
  ffmpeg: { available: boolean; path: string };
  ytdlp: { available: boolean; path: string | null };
}

// ── Slice 3: scripts ─────────────────────────────────────────────

export type VideoType = 'ig_reel' | 'tiktok' | 'yt_short' | 'fb_reel';
export const VIDEO_TYPES: { id: VideoType; label: string; badge: string }[] = [
  { id: 'ig_reel', label: 'Instagram Reel', badge: 'IG REEL' },
  { id: 'tiktok', label: 'TikTok', badge: 'TIKTOK' },
  { id: 'yt_short', label: 'YouTube Short', badge: 'YT SHORT' },
  { id: 'fb_reel', label: 'Facebook Reel', badge: 'FB REEL' },
];

/** What fills a shot slot when filming. */
export type Slot = 'camera' | 'screen_recording' | 'broll' | 'text_card' | 'product';
export const SLOT_LABEL: Record<Slot, string> = {
  camera: 'Camera on you',
  screen_recording: 'Screen recording',
  broll: 'B-roll',
  text_card: 'Text card',
  product: 'Product',
};

export interface PlannedShot {
  index: number;
  role: ShotRole;
  slot: Slot;
  duration: number; // target seconds (from the swipe)
  word_budget: number;
  on_screen_text: string;
  visual: string; // direction for what to show
}

export interface Script {
  id: string;
  title: string;
  kit_id: string;
  type: VideoType;
  body: string;
  wpm: number;
  tags: string[];
  folder: string;
  saved_for_later: boolean;
  swipe_id: string | null;
  brand_id: string | null;
  topic: string | null;
  shot_list: PlannedShot[] | null;
  meta: { prompt?: string; hook_alternatives?: string[]; adapted_by?: string; warnings?: string[] };
  created_at: string;
  updated_at: string;
  // joined for list rows
  swipe_thumb?: string | null;
  swipe_creator?: string | null;
}

export interface Hook {
  id: string;
  text: string;
  brand_id: string | null;
  source: 'saved' | 'ai' | 'swipe';
}

export interface Session {
  id: string;
  script_id: string;
  name: string;
  status: 'to_film' | 'filmed' | 'edited';
  mode: 'film' | 'heygen';
  created_at: string;
  takes?: number;
  timeline_id?: string | null;
}

export interface TimelineRow {
  id: string;
  project_id: string;
  session_id: string | null;
  name: string;
  duration: number;
  rec: boolean;
  created_at: string;
}

// ── Slice 4: studio ───────────────────────────────────────────────

export interface CameraConfig {
  cam: number; // 1-based tile number
  deviceId: string | null;
  label: string;
  look: import('./audio').LookPreset;
  profile: import('./audio').ColorProfile;
  correction: import('./audio').ColorCorrection;
}

export interface StudioSetup {
  layout: 1 | 2 | 4 | 5; // 5 = one big + strip
  cameras: CameraConfig[];
  mixer: import('./audio').MixerSettings;
  prompterFollowsRecording: boolean;
}

export interface TakeFile {
  cam: number;
  label: string;
  raw: string; // media URL of the original recording (never modified)
  mp4: string | null; // processed H.264/AAC
  width?: number;
  height?: number;
}

export interface TakeMarker {
  t: number; // seconds from take start
  kind: 'shot' | 'slate' | 'mark';
  shot?: number;
  label?: string;
}

export interface Take {
  id: string;
  session_id: string;
  timeline_id: string | null;
  idx: number;
  started_at: string;
  duration: number;
  status: 'recording' | 'generating' | 'processing' | 'ready' | 'error';
  files: TakeFile[];
  markers: TakeMarker[];
  settings: Partial<StudioSetup>;
  error: string | null;
}

export interface Preflight {
  diskFreeBytes: number;
  dataDir: string;
  ffmpeg: boolean;
  videoEncoder: string;
}

// ── Slice 5: assets, autocut, export ─────────────────────────────────────────

export type AssetKind = 'broll' | 'screen' | 'music' | 'sfx' | 'image' | 'take' | 'lut' | 'overlay' | 'voice';
export interface Asset {
  id: string;
  kind: AssetKind;
  url: string;
  name: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  thumb: string | null;
  note: string; // what's in it (helps Claude place it)
  builtin: boolean;
  /** Project it was imported into; null = shared by every project. */
  projectId?: string | null;
}

export interface ExportRow {
  id: string;
  timeline_id: string;
  url: string;
  srt: string | null;
  created_at: string;
  meta: { duration?: number; lufs?: number; encoder?: string; bytes?: number };
}

export interface AutoCutReport {
  shots: number;
  duration: number;
  targetDuration: number | null;
  takesUsed: number;
  retakesDropped: number;
  fillersRemoved: number;
  silenceRemoved: number; // seconds
  transcriptSource: string;
  director: 'claude' | 'rules';
  missingShots: number[];
  placeholders: number;
}

// ── Slice 7: publishing ──────────────────────────────────────────────────────

export type Platform = 'youtube' | 'instagram' | 'facebook' | 'tiktok';
export const PLATFORM_LABEL: Record<Platform, string> = { youtube: 'YouTube Shorts', instagram: 'Instagram Reels', facebook: 'Facebook Reels', tiktok: 'TikTok' };
/** Caption limits (characters) per platform. */
export const CAPTION_LIMIT: Record<Platform, number> = { youtube: 5000, instagram: 2200, facebook: 2200, tiktok: 2200 };

export interface Connection {
  id: string;
  brand_id: string | null;
  platform: Platform;
  account: string; // display name / handle
  account_id: string;
  created_at: string;
  meta: { expires_at?: string; scopes?: string[]; note?: string; unaudited?: boolean };
}

export type PostStatus = 'queued' | 'scheduled' | 'uploading' | 'processing' | 'published' | 'failed' | 'manual' | 'cancelled';
export interface Post {
  id: string;
  brand_id: string | null;
  platform: Platform;
  connection_id: string | null;
  account: string | null;
  export_id: string | null;
  title: string | null;
  caption: string | null;
  status: PostStatus;
  url: string | null;
  error: string | null;
  scheduled_at: string | null;
  progress: number;
  ts: string;
  options: PostOptions;
}

export interface PostOptions {
  privacy?: 'public' | 'unlisted' | 'private' | 'SELF_ONLY' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'PUBLIC_TO_EVERYONE';
  coverMs?: number;
  shareToFeed?: boolean; // Instagram
  allowComments?: boolean; // TikTok
  allowDuet?: boolean;
  allowStitch?: boolean;
  nativeSchedule?: boolean; // the platform holds the scheduled post (YouTube, Facebook)
}

export interface ExportListItem extends ExportRow {
  timeline_name: string;
  file: string; // absolute path (for "Show in folder")
}

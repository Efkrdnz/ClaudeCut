/** Gemini's prebuilt voices (name → character), for narration. */
export const TTS_VOICES: { id: string; style: string; tone: 'bright' | 'deep' | 'neutral' }[] = [
  { id: 'Puck', style: 'Upbeat', tone: 'bright' },
  { id: 'Fenrir', style: 'Excitable', tone: 'deep' },
  { id: 'Zephyr', style: 'Bright', tone: 'bright' },
  { id: 'Kore', style: 'Firm', tone: 'neutral' },
  { id: 'Charon', style: 'Informative', tone: 'deep' },
  { id: 'Orus', style: 'Firm', tone: 'deep' },
  { id: 'Aoede', style: 'Breezy', tone: 'bright' },
  { id: 'Leda', style: 'Youthful', tone: 'bright' },
  { id: 'Laomedeia', style: 'Upbeat', tone: 'bright' },
  { id: 'Sadachbia', style: 'Lively', tone: 'bright' },
  { id: 'Achird', style: 'Friendly', tone: 'neutral' },
  { id: 'Algenib', style: 'Gravelly', tone: 'deep' },
  { id: 'Alnilam', style: 'Firm', tone: 'deep' },
  { id: 'Rasalgethi', style: 'Informative', tone: 'neutral' },
  { id: 'Iapetus', style: 'Clear', tone: 'neutral' },
  { id: 'Erinome', style: 'Clear', tone: 'bright' },
  { id: 'Callirrhoe', style: 'Easy-going', tone: 'neutral' },
  { id: 'Umbriel', style: 'Easy-going', tone: 'neutral' },
  { id: 'Despina', style: 'Smooth', tone: 'bright' },
  { id: 'Algieba', style: 'Smooth', tone: 'deep' },
  { id: 'Enceladus', style: 'Breathy', tone: 'deep' },
  { id: 'Autonoe', style: 'Bright', tone: 'bright' },
  { id: 'Schedar', style: 'Even', tone: 'neutral' },
  { id: 'Gacrux', style: 'Mature', tone: 'deep' },
  { id: 'Pulcherrima', style: 'Forward', tone: 'bright' },
  { id: 'Zubenelgenubi', style: 'Casual', tone: 'neutral' },
  { id: 'Vindemiatrix', style: 'Gentle', tone: 'neutral' },
  { id: 'Sadaltager', style: 'Knowledgeable', tone: 'neutral' },
  { id: 'Sulafat', style: 'Warm', tone: 'neutral' },
  { id: 'Achernar', style: 'Soft', tone: 'bright' },
];
export const TTS_STYLES = [
  { id: 'hype', label: 'Hype YouTuber', prompt: 'An energetic gaming YouTuber hyping up a new Minecraft mod: fast, excited, punchy.' },
  { id: 'trailer', label: 'Movie trailer', prompt: 'An epic movie trailer narrator: deep, dramatic, with weight on every line.' },
  { id: 'friendly', label: 'Friendly guide', prompt: 'A friendly, clear tutorial host: warm, relaxed, easy to follow.' },
  { id: 'calm', label: 'Calm', prompt: 'Calm and natural.' },
] as const;
export type TtsStyle = (typeof TTS_STYLES)[number]['id'];

// ── Fish Audio ───────────────────────────────────────────────────────────────

/** "auto" = S3 Pro, or its free tier when the account has no credit. */
export type FishModel = 'auto' | 's3-pro' | 's3-pro-free' | 's2.1-pro';
export const FISH_MODELS: { id: FishModel; label: string }[] = [
  { id: 'auto', label: 'Best available' },
  { id: 's3-pro', label: 'S3 Pro (paid)' },
  { id: 's3-pro-free', label: 'S3 Pro Free (free)' },
  { id: 's2.1-pro', label: 'S2.1 Pro (paid, older)' },
];
export interface FishVoice {
  id: string;
  title: string;
  description: string;
  state?: string; // created / training / trained / failed
  languages: string[];
  tags: string[];
  sample: string | null; // audio URL of a sample
  mine: boolean;
  visibility?: string;
}
/** A voice setting is a Gemini voice name, or "fish:<id>" for a Fish Audio voice. */
export const isFishVoice = (v: string | undefined) => !!v?.startsWith('fish:');
export const fishIdOf = (v: string) => v.slice(5);

/** What to read when cloning a voice: varied sounds and a natural, expressive delivery (about 40 s). */
export const CLONE_SCRIPT =
  'Hey everyone, welcome back to the channel! Today I’m showing you something I’ve been working on for weeks, and honestly, I think you’re going to love it. ' +
  'Wait, did that really just happen? No way! Okay, okay, let me slow down and explain how it works. ' +
  'First, you grab the item from your inventory. Then you hold right-click, and boom: there it is. ' +
  'Quick question for you: what would you build with this? Let me know in the comments below. ' +
  'And if you enjoyed this, you know what to do. Thanks for watching, and I’ll see you in the next one.';

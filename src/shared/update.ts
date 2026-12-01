/** In-app updates from GitHub Releases (shared between Electron main and the renderer). */
export type UpdateStatus = 'disabled' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';

export interface UpdateState {
  status: UpdateStatus;
  current: string; // running version
  version?: string; // newest version on GitHub
  notes?: string;
  progress?: number; // 0..1 while downloading
  error?: string;
  portable: boolean; // portable exe can't replace itself: offer the download page instead
  url?: string; // release page
  checkedAt?: number;
}

/** Numeric compare of dotted versions ("0.1.12" > "0.1.9"); pre-release suffixes sort before the release. */
export function newerThan(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    return { n: main.split('.').map((x) => parseInt(x, 10) || 0), pre: pre ?? null };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d) return d > 0;
  }
  if (x.pre === y.pre) return false;
  if (x.pre === null) return true; // release beats its pre-release
  if (y.pre === null) return false;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true }) > 0;
}

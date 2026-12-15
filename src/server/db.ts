import { DatabaseSync } from 'node:sqlite';
import { nanoid } from 'nanoid';
import { config } from './config';
import { DEFAULT_LAYOUT } from '../shared/types';

// Built-in node:sqlite (no native module to rebuild for Electron on Windows).
export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const MIGRATIONS: string[] = [
  /* 1 — schema from BUILD_PROMPT §5, plus usage/settings */ `
  CREATE TABLE brands (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, logo TEXT,
    voice_md TEXT NOT NULL DEFAULT '', colors_json TEXT NOT NULL DEFAULT '{}', fonts_json TEXT NOT NULL DEFAULT '{}',
    sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE connections (
    id TEXT PRIMARY KEY, brand_id TEXT REFERENCES brands(id) ON DELETE CASCADE,
    platform TEXT NOT NULL, account TEXT, token_enc BLOB, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, brand_id TEXT REFERENCES brands(id) ON DELETE SET NULL,
    layout_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE swipes (
    id TEXT PRIMARY KEY, kit_id TEXT NOT NULL, url TEXT, title TEXT NOT NULL DEFAULT '', creator TEXT,
    folder TEXT NOT NULL DEFAULT 'Reels / Reel Kits', tags TEXT NOT NULL DEFAULT '[]', bookmarked INTEGER NOT NULL DEFAULT 0,
    brand_id TEXT REFERENCES brands(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending', error TEXT, video_path TEXT, thumb_path TEXT,
    stats_json TEXT, shots_json TEXT NOT NULL DEFAULT '[]', transcript_json TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE scripts (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, kit_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'ig_reel',
    body TEXT NOT NULL DEFAULT '', wpm INTEGER NOT NULL DEFAULT 184, tags TEXT NOT NULL DEFAULT '[]',
    folder TEXT NOT NULL DEFAULT 'Reels / Reel Kits', saved_for_later INTEGER NOT NULL DEFAULT 0,
    swipe_id TEXT REFERENCES swipes(id) ON DELETE SET NULL, brand_id TEXT REFERENCES brands(id) ON DELETE SET NULL,
    shot_list_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (id TEXT PRIMARY KEY, script_id TEXT REFERENCES scripts(id) ON DELETE CASCADE, status TEXT NOT NULL);
  CREATE TABLE timelines (
    id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
    edl_json TEXT NOT NULL DEFAULT '{}', duration REAL NOT NULL DEFAULT 0, rec INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE assets (id TEXT PRIMARY KEY, path TEXT NOT NULL, kind TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE exports (id TEXT PRIMARY KEY, timeline_id TEXT REFERENCES timelines(id) ON DELETE CASCADE, path TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE posts (id TEXT PRIMARY KEY, brand_id TEXT, platform TEXT NOT NULL, status TEXT NOT NULL, url TEXT, ts TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, model TEXT, task TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
    ts TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  /* 2 — Slice 3: scripts metadata, hook bank, sessions/timelines linkage */ `
  ALTER TABLE scripts ADD COLUMN topic TEXT;
  ALTER TABLE scripts ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE scripts ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
  CREATE TABLE hooks (
    id TEXT PRIMARY KEY, text TEXT NOT NULL, brand_id TEXT REFERENCES brands(id) ON DELETE CASCADE,
    source TEXT NOT NULL DEFAULT 'saved', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE sessions ADD COLUMN name TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'film';
  ALTER TABLE sessions ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
  ALTER TABLE timelines ADD COLUMN session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL;
  `,
  /* 3 — Slice 4: takes recorded in the Studio */ `
  CREATE TABLE takes (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    timeline_id TEXT REFERENCES timelines(id) ON DELETE SET NULL, idx INTEGER NOT NULL,
    started_at TEXT NOT NULL, duration REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'recording',
    files_json TEXT NOT NULL DEFAULT '[]', markers_json TEXT NOT NULL DEFAULT '[]', settings_json TEXT NOT NULL DEFAULT '{}',
    error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  /* 4 — Slice 5: transcripts per take, export details */ `
  ALTER TABLE takes ADD COLUMN transcript_json TEXT;
  ALTER TABLE exports ADD COLUMN srt_path TEXT;
  ALTER TABLE exports ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
  `,
  /* 5 — Slice 7: publishing */ `
  ALTER TABLE connections ADD COLUMN account_id TEXT;
  ALTER TABLE connections ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE posts ADD COLUMN connection_id TEXT;
  ALTER TABLE posts ADD COLUMN export_id TEXT;
  ALTER TABLE posts ADD COLUMN account TEXT;
  ALTER TABLE posts ADD COLUMN title TEXT;
  ALTER TABLE posts ADD COLUMN caption TEXT;
  ALTER TABLE posts ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE posts ADD COLUMN external_id TEXT;
  ALTER TABLE posts ADD COLUMN error TEXT;
  ALTER TABLE posts ADD COLUMN scheduled_at TEXT;
  ALTER TABLE posts ADD COLUMN progress REAL NOT NULL DEFAULT 0;
  `,
  /* 6 — presets: transitions, colour looks, text styles, AI recipes */ `
  CREATE TABLE presets (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, data_json TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX presets_kind ON presets(kind, created_at);
  `,
  /* 7 — media belongs to a project (NULL = shared: built-ins, older imports) */ `
  ALTER TABLE assets ADD COLUMN project_id TEXT;
  CREATE INDEX assets_project ON assets(project_id);
  `,
  /* 8 — the AI chat of each timeline */ `
  CREATE TABLE chats (timeline_id TEXT PRIMARY KEY REFERENCES timelines(id) ON DELETE CASCADE, messages_json TEXT NOT NULL DEFAULT '[]');
  `,
  /* 9 — video plans (analysis, script, shot list) of a project */ `
  CREATE TABLE plans (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, plan_json TEXT NOT NULL, sources_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX plans_project ON plans(project_id);
  `,
  /* 10 — prompt-cache reads, counted apart (they cost about a tenth of fresh input) */ `
  ALTER TABLE usage ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0;
  `,
];

/** Data fix-ups that go with a migration. */
const AFTER: Record<number, () => void> = {
  // Older imports: give each to the project whose edits use it; unused ones stay shared.
  7: () => {
    const tls = db.prepare('SELECT project_id, edl_json FROM timelines WHERE project_id IS NOT NULL').all() as { project_id: string; edl_json: string }[];
    const rows = db.prepare("SELECT id, path, meta_json FROM assets WHERE kind != 'take'").all() as { id: string; path: string; meta_json: string }[];
    const set = db.prepare('UPDATE assets SET project_id=? WHERE id=?');
    for (const r of rows) {
      if (JSON.parse(r.meta_json || '{}').builtin) continue;
      const name = r.path.split(/[\\/]/).pop()!;
      const owners = new Set(tls.filter((t) => t.edl_json.includes(name)).map((t) => t.project_id));
      if (owners.size === 1) set.run([...owners][0], r.id);
    }
  },
};

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY)');
  const done = new Set(db.prepare('SELECT version FROM _migrations').all().map((r: any) => r.version));
  MIGRATIONS.forEach((sql, i) => {
    const v = i + 1;
    if (done.has(v)) return;
    tx(() => {
      db.exec(sql);
      AFTER[v]?.();
      db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
    });
  });
}

const DEMO_BRANDS = [
  {
    name: 'Studio North',
    slug: 'studio-north',
    logo: 'SN',
    colors: { primary: '#f5a623', accent: '#1b1f24' },
    voice:
      '# Studio North voice\n\n- Direct, practical, no hype.\n- Short sentences. One idea per line.\n- Talks to one person ("you"), never "guys".\n- Shows the result first, then how.\n- Banned: "game-changer", "insane", "literally".\n',
  },
  {
    name: 'Daily Build',
    slug: 'daily-build',
    logo: 'DB',
    colors: { primary: '#4fb3d9', accent: '#0f172a' },
    voice: '# Daily Build voice\n\n- Curious and nerdy, explains the why.\n- Uses concrete numbers.\n- Ends with a question to the viewer.\n',
  },
  {
    name: 'Calm Coach',
    slug: 'calm-coach',
    logo: 'CC',
    colors: { primary: '#3ddc57', accent: '#10261a' },
    voice: '# Calm Coach voice\n\n- Warm, slow, reassuring.\n- Second person, present tense.\n- No exclamation marks.\n',
  },
];

function seed() {
  const n = (db.prepare('SELECT COUNT(*) c FROM brands').get() as any).c;
  if (n === 0) {
    const ins = db.prepare(
      'INSERT INTO brands (id,name,slug,logo,voice_md,colors_json,fonts_json,sort) VALUES (?,?,?,?,?,?,?,?)',
    );
    DEMO_BRANDS.forEach((b, i) =>
      ins.run(nanoid(10), b.name, b.slug, b.logo, b.voice, JSON.stringify(b.colors), JSON.stringify({ heading: 'Inter', body: 'Inter' }), i),
    );
  }
  const p = (db.prepare('SELECT COUNT(*) c FROM projects').get() as any).c;
  if (p === 0) {
    const today = new Date().toISOString().slice(0, 10);
    db.prepare('INSERT INTO projects (id,name,brand_id,layout_json) VALUES (?,?,?,?)').run(
      nanoid(10),
      `Swipe IG ${today}`,
      null,
      JSON.stringify(DEFAULT_LAYOUT),
    );
  }
  db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('token_budget','400000')").run();
}

migrate();
seed();

export function getSetting(key: string, fallback = ''): string {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as any;
  return r ? r.value : fallback;
}
export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
}

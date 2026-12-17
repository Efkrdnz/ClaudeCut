/**
 * API keys, developer-app credentials and account tokens.
 * Order: environment (.env) first, then values saved in the app, encrypted with the OS keychain
 * via Electron safeStorage (DPAPI on Windows). Without Electron (dev server) nothing can be saved
 * from the UI, unless ARK_DEV_PLAIN_SECRETS=1 is set for local testing (base64 only, NOT encrypted).
 */
import { createRequire } from 'node:module';
import { db } from './db';

export const SECRET_NAMES = [
  'HEYGEN_API_KEY',
  'GEMINI_API_KEY',
  'FISH_API_KEY',
  'GITHUB_TOKEN',
  'ANTHROPIC_API_KEY',
  'YOUTUBE_CLIENT_ID',
  'YOUTUBE_CLIENT_SECRET',
  'META_APP_ID',
  'META_APP_SECRET',
  'TIKTOK_CLIENT_KEY',
  'TIKTOK_CLIENT_SECRET',
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

type SafeStorage = { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string };
let safe: SafeStorage | null = null;
try {
  const req = createRequire(import.meta.url ?? __filename);
  const electron = req('electron');
  if (electron && typeof electron === 'object' && electron.safeStorage) safe = electron.safeStorage as SafeStorage;
} catch {
  safe = null;
}

const devPlain = () => process.env.ARK_DEV_PLAIN_SECRETS === '1' && !safe;
export const canStoreSecrets = () => (!!safe && safe.isEncryptionAvailable()) || devPlain();

/** Encrypt a string for storage (base64). */
export function seal(value: string): string {
  if (safe && safe.isEncryptionAvailable()) return 'k:' + safe.encryptString(value).toString('base64');
  if (devPlain()) return 'p:' + Buffer.from(value, 'utf8').toString('base64');
  throw new Error('Saving credentials needs the desktop app (OS keychain). In dev, use .env.');
}
export function unseal(stored: string): string {
  if (stored.startsWith('k:') && safe) return safe.decryptString(Buffer.from(stored.slice(2), 'base64'));
  if (stored.startsWith('p:') && devPlain()) return Buffer.from(stored.slice(2), 'base64').toString('utf8');
  if (!stored.includes(':') && safe) return safe.decryptString(Buffer.from(stored, 'base64')); // pre-prefix values
  throw new Error('Cannot decrypt a saved credential here');
}

export function getSecret(name: SecretName): string {
  if (process.env[name]) return process.env[name]!;
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(`secret:${name}`) as any;
  if (!row) return '';
  try {
    return unseal(row.value);
  } catch {
    return '';
  }
}

export function secretSource(name: SecretName): 'env' | 'stored' | 'missing' {
  if (process.env[name]) return 'env';
  return getSecret(name) ? 'stored' : 'missing';
}

export function setSecret(name: SecretName, value: string) {
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`secret:${name}`, seal(value.trim()));
}

export function deleteSecret(name: SecretName) {
  db.prepare('DELETE FROM settings WHERE key=?').run(`secret:${name}`);
}

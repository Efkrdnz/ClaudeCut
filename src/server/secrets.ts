/**
 * API keys and tokens.
 * Order: environment (.env) first, then values saved in the app, which are encrypted with the OS
 * keychain via Electron safeStorage (DPAPI on Windows). Without Electron (dev server) nothing can be
 * saved from the UI: use .env.
 */
import { createRequire } from 'node:module';
import { db } from './db';

export const SECRET_NAMES = ['HEYGEN_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY'] as const;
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

export const canStoreSecrets = () => !!safe && safe.isEncryptionAvailable();

export function getSecret(name: SecretName): string {
  if (process.env[name]) return process.env[name]!;
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(`secret:${name}`) as any;
  if (!row || !canStoreSecrets()) return '';
  try {
    return safe!.decryptString(Buffer.from(row.value, 'base64'));
  } catch {
    return '';
  }
}

export function secretSource(name: SecretName): 'env' | 'stored' | 'missing' {
  if (process.env[name]) return 'env';
  return getSecret(name) ? 'stored' : 'missing';
}

export function setSecret(name: SecretName, value: string) {
  if (!canStoreSecrets()) throw new Error('Saving keys needs the desktop app (OS keychain). In dev, put it in .env instead.');
  const enc = safe!.encryptString(value.trim()).toString('base64');
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`secret:${name}`, enc);
}

export function deleteSecret(name: SecretName) {
  db.prepare('DELETE FROM settings WHERE key=?').run(`secret:${name}`);
}

/**
 * Sticker icons: an image asset id, or an emoji rendered once to a transparent PNG asset (so the
 * export, which can't draw colour emoji, shows exactly what the preview shows).
 */
import type { Asset } from '@shared/types';
import { api } from './api';

const cache = new Map<string, string>();

export async function resolveIcons(icons: string[]): Promise<Map<string, string>> {
  const assets: Asset[] = await api.assets('image');
  for (const icon of [...new Set(icons.filter(Boolean))]) {
    if (cache.has(icon)) continue;
    const byId = assets.find((a) => a.id === icon);
    if (byId) {
      cache.set(icon, byId.url);
      continue;
    }
    const name = `emoji ${icon}`;
    const existing = assets.find((a) => a.name === name);
    if (existing) {
      cache.set(icon, existing.url);
      continue;
    }
    const blob = await emojiPng(icon);
    if (!blob) continue;
    const a = await api.uploadAsset(new File([blob], `${name}.png`, { type: 'image/png' }), 'image');
    cache.set(icon, a.url);
  }
  return cache;
}

async function emojiPng(emoji: string): Promise<Blob | null> {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${size * 0.82}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
  g.fillText(emoji, size / 2, size / 2 + size * 0.04);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
}

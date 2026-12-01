import type { Brand, Job, Project, ProviderStatus, Swipe, UsageSummary, VoiceCheckResult } from '@shared/types';

declare global {
  interface Window {
    ark?: { token: string; platform: string; pathForFile(f: File): string };
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (window.ark?.token) headers['x-ark-token'] = window.ark.token;
  if (!(body instanceof FormData) && body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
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
};

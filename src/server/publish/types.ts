import type { Platform, PostOptions } from '../../shared/types';
import type { SecretName } from '../secrets';

export type Provider = 'google' | 'meta' | 'tiktok';

export interface TokenBundle {
  access_token: string;
  refresh_token?: string;
  expires_at?: number; // epoch ms
  [k: string]: unknown;
}

export interface NewConnection {
  platform: Platform;
  account: string;
  account_id: string;
  token: TokenBundle;
  meta?: Record<string, unknown>;
}

export interface StoredConnection {
  id: string;
  platform: Platform;
  account: string;
  account_id: string;
  token: TokenBundle;
  meta: Record<string, any>;
}

export interface PublishInput {
  file: string;
  title: string;
  caption: string;
  options: PostOptions;
  scheduledAt: Date | null; // only passed when the platform schedules natively
  coverJpg: string | null; // extracted cover frame, when available
}

export interface PublishResult {
  externalId: string;
  url: string | null;
  status: 'published' | 'processing' | 'scheduled';
}

export interface ProviderAdapter {
  provider: Provider;
  platforms: Platform[];
  credentials: [SecretName, SecretName];
  /** Developer-app setup steps, shown in the app. */
  guide: string[];
  authorizeUrl(a: { clientId: string; redirect: string; state: string; challenge: string }): string;
  exchange(a: { clientId: string; clientSecret: string; code: string; redirect: string; verifier: string }): Promise<NewConnection[]>;
}

export interface PlatformAdapter {
  platform: Platform;
  nativeSchedule: boolean;
  /** Refresh tokens if needed; return the (possibly updated) token. */
  fresh(c: StoredConnection): Promise<TokenBundle>;
  publish(c: StoredConnection, p: PublishInput, progress: (f: number) => void): Promise<PublishResult>;
  /** For uploads that finish processing later. */
  check?(c: StoredConnection, externalId: string): Promise<PublishResult | null>;
}

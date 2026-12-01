import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Copy, ExternalLink, KeyRound, Link2, Trash2 } from 'lucide-react';
import { PLATFORM_LABEL, type Connection, type Platform } from '@shared/types';
import { api } from '../../lib/api';
import { Button, cx, Select } from '../../ui';

export const PLATFORM_COLOR: Record<Platform, string> = { youtube: '#ff3b30', instagram: '#d6249f', facebook: '#1877f2', tiktok: '#25f4ee' };
export const PLATFORM_SHORT: Record<Platform, string> = { youtube: 'YT', instagram: 'IG', facebook: 'FB', tiktok: 'TT' };

export function PlatformMark({ p, size = 22 }: { p: Platform; size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-[5px] font-black text-black" style={{ width: size, height: size, fontSize: size * 0.42, background: PLATFORM_COLOR[p] }}>
      {PLATFORM_SHORT[p]}
    </span>
  );
}

const PROVIDER_LABEL = { google: 'YouTube (Google)', meta: 'Instagram + Facebook (Meta)', tiktok: 'TikTok' } as const;
const CRED_LABEL: Record<string, string> = {
  YOUTUBE_CLIENT_ID: 'Client ID',
  YOUTUBE_CLIENT_SECRET: 'Client secret',
  META_APP_ID: 'App ID',
  META_APP_SECRET: 'App secret',
  TIKTOK_CLIENT_KEY: 'Client key',
  TIKTOK_CLIENT_SECRET: 'Client secret',
};

/** Per-brand publishing connections: developer-app credentials, sign-in, connected accounts. */
export function Connections({ brandId: initialBrand }: { brandId: string | null }) {
  const brands = useQuery({ queryKey: ['brands'], queryFn: api.brands });
  const [brandId, setBrandId] = useState<string | null>(initialBrand);
  useEffect(() => setBrandId(initialBrand), [initialBrand]);
  const providers = useQuery({ queryKey: ['providers'], queryFn: api.providers });
  const conns = useQuery({ queryKey: ['connections', brandId], queryFn: () => api.connections(brandId), enabled: !!brandId });

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-[12px] text-ink-2">
        Accounts for brand
        <Select className="w-[200px]" value={brandId ?? ''} onChange={(e) => setBrandId(e.target.value || null)}>
          <option value="">Pick a brand…</option>
          {(brands.data ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </div>
      {!brandId && <p className="text-[12px] text-ink-3">Connections belong to a brand, so each brand posts to its own accounts.</p>}
      {brandId &&
        (providers.data?.providers ?? []).map((p) => (
          <ProviderCard key={p.provider} p={p} brandId={brandId} canStore={!!providers.data?.canStore} accounts={(conns.data ?? []).filter((c) => p.platforms.includes(c.platform))} />
        ))}
    </div>
  );
}

function ProviderCard({
  p,
  brandId,
  canStore,
  accounts,
}: {
  p: { provider: 'google' | 'meta' | 'tiktok'; platforms: Platform[]; credentials: { name: string; source: string }[]; configured: boolean; guide: string[]; redirect: string };
  brandId: string;
  canStore: boolean;
  accounts: Connection[];
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(!p.configured);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [token, setToken] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['providers'] });
    qc.invalidateQueries({ queryKey: ['connections'] });
  };

  const saveCreds = useMutation({
    mutationFn: async () => {
      for (const [k, v] of Object.entries(vals)) if (v.trim()) await api.saveSecret(k, v.trim());
    },
    onSuccess: () => {
      setVals({});
      refresh();
      setMsg({ ok: true, text: 'Saved.' });
    },
    onError: (e) => setMsg({ ok: false, text: (e as Error).message }),
  });

  const connect = useMutation({
    mutationFn: () => api.startConnect(p.provider, brandId),
    onSuccess: (r) => {
      setMsg(null);
      setAttempt(r.state);
      window.open(r.authUrl, '_blank'); // Electron sends https links to the system browser
    },
    onError: (e) => setMsg({ ok: false, text: (e as Error).message }),
  });

  // Wait for the browser sign-in to come back
  useEffect(() => {
    if (!attempt) return;
    const t = setInterval(async () => {
      const a = await api.connectAttempt(attempt).catch(() => null);
      if (!a || a.status === 'waiting') return;
      clearInterval(t);
      setAttempt(null);
      setMsg(a.status === 'done' ? { ok: true, text: `Connected: ${a.accounts.join(', ')}` } : { ok: false, text: a.error ?? 'Sign-in failed' });
      refresh();
    }, 1200);
    return () => clearInterval(t);
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const pasteToken = useMutation({
    mutationFn: () => api.connectMetaToken(brandId, token),
    onSuccess: (r) => {
      setToken('');
      setMsg({ ok: true, text: `Connected: ${r.accounts.join(', ')}` });
      refresh();
    },
    onError: (e) => setMsg({ ok: false, text: (e as Error).message }),
  });

  return (
    <div className="rounded-[8px] border border-line bg-panel-2 p-3">
      <div className="flex items-center gap-2">
        <div className="flex -space-x-1">
          {p.platforms.map((pl) => (
            <PlatformMark key={pl} p={pl} />
          ))}
        </div>
        <div className="flex-1 font-semibold">{PROVIDER_LABEL[p.provider]}</div>
        <Button size="sm" variant={p.configured ? 'gold' : 'dark'} disabled={!p.configured || !!attempt || connect.isPending} onClick={() => connect.mutate()}>
          <Link2 size={13} /> {attempt ? 'Waiting for browser…' : accounts.length ? 'Connect another' : 'Connect account'}
        </Button>
      </div>

      {accounts.length > 0 && (
        <div className="mt-2 space-y-1">
          {accounts.map((c) => (
            <div key={c.id} className="flex items-center gap-2 rounded-[6px] bg-panel px-2 py-1 text-[12px]">
              <PlatformMark p={c.platform} size={18} />
              <span className="font-semibold">{c.account}</span>
              <span className="text-ink-3">{PLATFORM_LABEL[c.platform]}</span>
              <div className="flex-1" />
              <button
                onClick={() => confirm(`Disconnect ${c.account} (${PLATFORM_LABEL[c.platform]})?`) && api.deleteConnection(c.id).then(refresh)}
                className="text-ink-3 hover:text-rec"
                title="Disconnect"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {msg && <p className={cx('mt-2 text-[12px]', msg.ok ? 'text-payoff' : 'text-rec')}>{msg.text}</p>}

      <button onClick={() => setOpen(!open)} className="mt-2 flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink">
        <ChevronDown size={12} className={cx('transition', open && 'rotate-180')} /> Developer app setup {p.configured ? '(done)' : '(needed once)'}
      </button>
      {open && (
        <div className="mt-2 space-y-2 border-t border-line pt-2">
          <ol className="list-decimal space-y-1 pl-4 text-[12px] leading-snug text-ink-2">
            {p.guide.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ol>
          <div className="flex items-center gap-2 text-[12px]">
            <span className="text-ink-3">Redirect URI</span>
            <code className="flex-1 truncate rounded bg-panel px-1.5 py-0.5 font-mono text-[11px] text-ink">{p.redirect}</code>
            <button onClick={() => navigator.clipboard.writeText(p.redirect)} className="text-ink-3 hover:text-gold" title="Copy">
              <Copy size={13} />
            </button>
          </div>
          {canStore ? (
            <form
              className="grid grid-cols-[1fr_1fr_auto] gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                saveCreds.mutate();
              }}
            >
              {p.credentials.map((c) => (
                <div key={c.name} className="field flex h-8 items-center gap-1.5 px-2">
                  <KeyRound size={12} className="text-ink-3" />
                  <input
                    type="password"
                    autoComplete="off"
                    value={vals[c.name] ?? ''}
                    onChange={(e) => setVals({ ...vals, [c.name]: e.target.value })}
                    placeholder={`${CRED_LABEL[c.name] ?? c.name}${c.source !== 'missing' ? ' (saved)' : ''}`}
                    className="h-full min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                  />
                </div>
              ))}
              <Button size="sm" className="h-8" type="submit" disabled={!Object.values(vals).some((v) => v.trim()) || saveCreds.isPending}>
                Save
              </Button>
            </form>
          ) : (
            <p className="text-[12px] text-ink-3">Dev server: put {p.credentials.map((c) => c.name).join(' and ')} in .env (the desktop app saves them to the OS keychain).</p>
          )}
          {p.provider === 'meta' && (
            <details className="text-[12px] text-ink-2">
              <summary className="cursor-pointer text-ink-3 hover:text-ink">Or paste an access token (Graph API Explorer)</summary>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="User access token with pages + instagram_content_publish"
                  className="field h-8 flex-1 px-2 text-[12px]"
                />
                <Button size="sm" className="h-8" disabled={token.length < 20 || pasteToken.isPending} onClick={() => pasteToken.mutate()}>
                  Use token
                </Button>
              </div>
            </details>
          )}
          <a
            href={{ google: 'https://console.cloud.google.com/apis/credentials', meta: 'https://developers.facebook.com/apps/', tiktok: 'https://developers.tiktok.com/apps/' }[p.provider]}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] text-gold hover:underline"
          >
            Open developer console <ExternalLink size={11} />
          </a>
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import * as D from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Copy, Download, ExternalLink, FolderOpen, ImageIcon, RotateCcw, Send, Settings2, Sparkles, X } from 'lucide-react';
import { CAPTION_LIMIT, PLATFORM_LABEL, type Connection, type Platform, type Post, type PostOptions } from '@shared/types';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { Button, Chip, cx, Empty, Select } from '../../ui';
import { Connections, PlatformMark } from './Connections';

const UPLOAD_PAGES: Record<Platform, string> = {
  youtube: 'https://www.youtube.com/upload',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://business.facebook.com/latest/reels_composer',
  tiktok: 'https://www.tiktok.com/tiktokstudio/upload',
};
const TIKTOK_PRIVACY = [
  ['PUBLIC_TO_EVERYONE', 'Everyone'],
  ['FOLLOWER_OF_CREATOR', 'Followers'],
  ['MUTUAL_FOLLOW_FRIENDS', 'Friends'],
  ['SELF_ONLY', 'Only me'],
] as const;

interface Dest {
  key: string; // connection id or "manual:<platform>"
  platform: Platform;
  connection: Connection | null;
}

export function DeliverModule() {
  const { brandId } = useUi();
  const qc = useQueryClient();
  const exportsQ = useQuery({ queryKey: ['exports'], queryFn: api.exports });
  const conns = useQuery({ queryKey: ['connections', brandId], queryFn: () => api.connections(brandId), enabled: !!brandId });
  const [exportId, setExportId] = useState<string>('');
  const ex = exportsQ.data?.find((e) => e.id === exportId) ?? exportsQ.data?.[0];
  useEffect(() => {
    if (!exportId && exportsQ.data?.[0]) setExportId(exportsQ.data[0].id);
  }, [exportsQ.data, exportId]);

  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tag, setTag] = useState('');
  const [title, setTitle] = useState('');
  const [coverMs, setCoverMs] = useState<number | null>(null);
  const [coverImg, setCoverImg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [opts, setOpts] = useState<Record<string, PostOptions>>({});
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState('');
  const [review, setReview] = useState(false);
  const [manage, setManage] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  const dests: Dest[] = useMemo(() => {
    const list: Dest[] = (conns.data ?? []).map((c) => ({ key: c.id, platform: c.platform, connection: c }));
    for (const p of ['instagram', 'tiktok', 'youtube', 'facebook'] as Platform[]) if (!list.some((d) => d.platform === p)) list.push({ key: `manual:${p}`, platform: p, connection: null });
    return list;
  }, [conns.data]);

  const fullCaption = [caption.trim(), tags.length ? tags.map((t) => `#${t}`).join(' ') : ''].filter(Boolean).join('\n\n');
  const chosen = dests.filter((d) => selected[d.key]);
  const overLimit = chosen.filter((d) => fullCaption.length > CAPTION_LIMIT[d.platform]);

  const write = useMutation({
    mutationFn: () => api.writeCaption(ex!.id, brandId, [...new Set(chosen.map((d) => d.platform))]),
    onSuccess: (r) => {
      setCaption(r.caption);
      setTags(r.hashtags);
      setTitle(r.youtube_title);
      qc.invalidateQueries({ queryKey: ['usage'] });
    },
    onError: (e) => setErr((e as Error).message),
  });

  const publish = useMutation({
    mutationFn: () =>
      api.createPosts({
        export_id: ex!.id,
        brand_id: brandId,
        title,
        caption: fullCaption,
        scheduled_at: when === 'later' && at ? new Date(at).toISOString() : null,
        targets: chosen.map((d) => ({ platform: d.platform, connection_id: d.connection?.id ?? null, options: { ...(opts[d.key] ?? {}), ...(coverMs != null ? { coverMs } : {}) } })),
      }),
    onSuccess: () => {
      setReview(false);
      setSelected({});
      qc.invalidateQueries({ queryKey: ['posts'] });
    },
    onError: (e) => setErr((e as Error).message),
  });

  const grabCover = () => {
    const v = video.current;
    if (!v) return;
    setCoverMs(Math.round(v.currentTime * 1000));
    const c = document.createElement('canvas');
    c.width = 180;
    c.height = 320;
    c.getContext('2d')!.drawImage(v, 0, 0, 180, 320);
    try {
      setCoverImg(c.toDataURL('image/jpeg', 0.8));
    } catch {
      setCoverImg(null);
    }
  };

  if (!brandId) return <Empty title="Pick a brand">Publishing uses the brand’s own connected accounts. Choose a brand in the top bar.</Empty>;
  if (exportsQ.data && !exportsQ.data.length) return <Empty title="Nothing exported yet">Export a timeline first (Timeline → Export).</Empty>;
  if (!ex) return null;

  const setOpt = (key: string, patch: PostOptions) => setOpts((o) => ({ ...o, [key]: { ...(o[key] ?? {}), ...patch } }));
  const canReview = chosen.length > 0 && fullCaption.trim().length > 0 && overLimit.length === 0 && (when === 'now' || !!at);

  return (
    <div className="h-full space-y-3 overflow-y-auto p-3">
      {/* Export picker */}
      <div className="flex items-center gap-2">
        <Select className="min-w-0 flex-1" value={ex.id} onChange={(e) => setExportId(e.target.value)} aria-label="Export to publish">
          {exportsQ.data!.map((e) => (
            <option key={e.id} value={e.id}>
              {e.timeline_name} · {new Date(e.created_at + 'Z').toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {e.meta.duration?.toFixed(1)} s
              {e.meta.lufs != null ? ` · ${e.meta.lufs.toFixed(1)} LUFS` : ''}
            </option>
          ))}
        </Select>
        <Button size="sm" className="h-9" onClick={() => setManage(true)} title="Connected accounts">
          <Settings2 size={14} /> Accounts
        </Button>
      </div>

      <div className="grid grid-cols-[minmax(180px,240px)_1fr] gap-3">
        {/* Video + cover */}
        <div className="space-y-2">
          <video ref={video} src={ex.url} controls playsInline className="aspect-[9/16] w-full rounded-[8px] bg-black" />
          <Button size="sm" className="w-full" onClick={grabCover}>
            <ImageIcon size={13} /> Use this frame as cover
          </Button>
          {coverMs != null && (
            <div className="flex items-center gap-2 rounded-[6px] bg-panel-2 p-1.5 text-[11px] text-ink-2">
              {coverImg && <img src={coverImg} alt="" className="h-14 w-8 rounded-[3px] object-cover" />}
              Cover at {(coverMs / 1000).toFixed(2)} s
              <button className="ml-auto text-ink-3 hover:text-ink" onClick={() => (setCoverMs(null), setCoverImg(null))}>
                <X size={12} />
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {window.ark?.showItemInFolder ? (
              <Button size="sm" onClick={() => window.ark!.showItemInFolder!(ex.file)}>
                <FolderOpen size={13} /> Show file
              </Button>
            ) : (
              <a href={ex.url} download className="btn-dark inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 text-[12px]">
                <Download size={13} /> MP4
              </a>
            )}
            {ex.srt && (
              <a href={ex.srt} download className="btn-dark inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 text-[12px]">
                <Download size={13} /> .srt
              </a>
            )}
          </div>
        </div>

        {/* Copy + destinations */}
        <div className="min-w-0 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold">Caption</span>
            <Button size="sm" variant="gold" onClick={() => write.mutate()} disabled={write.isPending}>
              <Sparkles size={13} /> {write.isPending ? 'Writing…' : 'Write with Claude'}
            </Button>
          </div>
          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            rows={5}
            placeholder="Hook line that works without sound…"
            className="field w-full resize-y p-2.5 text-[13px] leading-relaxed"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map((t) => (
              <Chip key={t} onRemove={() => setTags(tags.filter((x) => x !== t))}>
                #{t}
              </Chip>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const v = tag.replace(/^#/, '').replace(/\s+/g, '');
                if (v && !tags.includes(v)) setTags([...tags, v]);
                setTag('');
              }}
            >
              <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="#hashtag" className="field h-7 w-[120px] px-2 text-[12px]" />
            </form>
          </div>
          <label className="block space-y-1">
            <span className="flex justify-between text-[12px] text-ink-2">
              YouTube title <span className={cx('font-mono', title.length > 100 ? 'text-rec' : 'text-ink-3')}>{title.length}/100</span>
            </span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Shown on YouTube (#Shorts is added)" className="field h-8 w-full px-2.5 text-[13px]" />
          </label>
          <div className="text-[11px] text-ink-3">
            {fullCaption.length} characters
            {overLimit.length > 0 && <span className="text-rec"> · too long for {overLimit.map((d) => PLATFORM_LABEL[d.platform]).join(', ')}</span>}
          </div>

          <div className="pt-1 text-[13px] font-semibold">Post to</div>
          <div className="space-y-1.5">
            {dests.map((d) => (
              <DestRow key={d.key} d={d} on={!!selected[d.key]} toggle={(v) => setSelected({ ...selected, [d.key]: v })} opts={opts[d.key] ?? {}} setOpt={(p) => setOpt(d.key, p)} caption={fullCaption} />
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="flex overflow-hidden rounded-[7px] border border-line">
              {(['now', 'later'] as const).map((w) => (
                <button key={w} onClick={() => setWhen(w)} className={cx('h-8 px-3 text-[12px] font-semibold', when === w ? 'bg-raised text-gold' : 'text-ink-3')}>
                  {w === 'now' ? 'Publish now' : 'Schedule'}
                </button>
              ))}
            </div>
            {when === 'later' && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="field h-8 px-2 text-[12px]" />}
          </div>
          {when === 'later' && chosen.some((d) => d.connection && (d.platform === 'instagram' || d.platform === 'tiktok')) && (
            <p className="text-[11px] text-gold">Instagram and TikTok can’t hold scheduled posts via their APIs: ARK posts them at that time, so keep ARK running. YouTube and Facebook hold the schedule themselves.</p>
          )}
          {err && <p className="text-[12px] text-rec">{err}</p>}
          <Button variant="gold" size="lg" className="w-full" disabled={!canReview} onClick={() => (setErr(null), setReview(true))}>
            <Send size={16} /> Review {chosen.length ? `(${chosen.length})` : ''}
          </Button>
        </div>
      </div>

      <PostLog brandId={brandId} />

      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        dests={chosen}
        opts={opts}
        caption={fullCaption}
        title={title}
        file={ex.timeline_name}
        when={when === 'later' && at ? new Date(at) : null}
        coverMs={coverMs}
        busy={publish.isPending}
        onConfirm={() => publish.mutate()}
      />
      <D.Root open={manage} onOpenChange={setManage}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[640px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
            <D.Title className="mb-3 text-[16px] font-semibold">Publishing accounts</D.Title>
            <Connections brandId={brandId} />
          </D.Content>
        </D.Portal>
      </D.Root>
    </div>
  );
}

function DestRow({ d, on, toggle, opts, setOpt, caption }: { d: Dest; on: boolean; toggle(v: boolean): void; opts: PostOptions; setOpt(p: PostOptions): void; caption: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={cx('rounded-[8px] border px-2.5 py-2', on ? 'border-gold/60 bg-gold/5' : 'border-line bg-panel-2')}>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} className="accent-[var(--color-gold)]" />
        <PlatformMark p={d.platform} size={20} />
        <span className="text-[13px] font-semibold">{d.connection ? d.connection.account : PLATFORM_LABEL[d.platform]}</span>
        <span className="text-[11px] text-ink-3">{d.connection ? PLATFORM_LABEL[d.platform] : 'not connected: manual upload'}</span>
      </label>
      {on && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-6 text-[12px] text-ink-2">
          {!d.connection && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  navigator.clipboard.writeText(caption);
                  setCopied(true);
                }}
              >
                <Copy size={12} /> {copied ? 'Copied' : 'Copy caption'}
              </Button>
              <a href={UPLOAD_PAGES[d.platform]} target="_blank" rel="noreferrer" className="btn-dark inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 text-[12px]">
                <ExternalLink size={12} /> Open upload page
              </a>
              <span className="text-[11px] text-ink-3">Logged as a manual upload.</span>
            </>
          )}
          {d.connection && d.platform === 'youtube' && (
            <Select className="w-[130px]" value={opts.privacy ?? 'public'} onChange={(e) => setOpt({ privacy: e.target.value as PostOptions['privacy'] })}>
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </Select>
          )}
          {d.connection && d.platform === 'instagram' && (
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={opts.shareToFeed !== false} onChange={(e) => setOpt({ shareToFeed: e.target.checked })} /> Also show in feed
            </label>
          )}
          {d.connection && d.platform === 'tiktok' && <TikTokOptions id={d.connection.id} opts={opts} setOpt={setOpt} />}
        </div>
      )}
    </div>
  );
}

function TikTokOptions({ id, opts, setOpt }: { id: string; opts: PostOptions; setOpt(p: PostOptions): void }) {
  const q = useQuery({ queryKey: ['tiktok-options', id], queryFn: () => api.tiktokOptions(id), staleTime: 5 * 60_000 });
  const allowed = q.data?.privacy ?? [];
  const choices = TIKTOK_PRIVACY.filter(([v]) => allowed.includes(v));
  useEffect(() => {
    if (choices.length && !choices.some(([v]) => v === opts.privacy)) setOpt({ privacy: choices[0][0] });
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isLoading) return <span className="text-[11px] text-ink-3">Checking what TikTok allows…</span>;
  if (q.error) return <span className="text-[11px] text-rec">{(q.error as Error).message}</span>;
  return (
    <>
      <Select className="w-[130px]" value={opts.privacy ?? choices[0]?.[0]} onChange={(e) => setOpt({ privacy: e.target.value as PostOptions['privacy'] })}>
        {choices.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      {(['allowComments', 'allowDuet', 'allowStitch'] as const).map((k) => (
        <label key={k} className="flex items-center gap-1">
          <input type="checkbox" checked={opts[k] !== false} onChange={(e) => setOpt({ [k]: e.target.checked })} /> {k.replace('allow', '')}
        </label>
      ))}
      {allowed.length === 1 && allowed[0] === 'SELF_ONLY' && (
        <span className="w-full text-[11px] text-gold">Your TikTok app isn’t audited yet, so TikTok only allows “Only me” (private) posts.</span>
      )}
    </>
  );
}

function ReviewDialog(p: {
  open: boolean;
  onOpenChange(o: boolean): void;
  dests: Dest[];
  opts: Record<string, PostOptions>;
  caption: string;
  title: string;
  file: string;
  when: Date | null;
  coverMs: number | null;
  busy: boolean;
  onConfirm(): void;
}) {
  const live = p.dests.filter((d) => d.connection);
  const privacyOf = (d: Dest) => {
    const o = p.opts[d.key] ?? {};
    if (d.platform === 'youtube') return p.when ? 'private until the scheduled time, then public' : (o.privacy ?? 'public');
    if (d.platform === 'tiktok') return TIKTOK_PRIVACY.find(([v]) => v === o.privacy)?.[1] ?? 'checking…';
    return 'public';
  };
  return (
    <D.Root open={p.open} onOpenChange={p.onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[560px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 space-y-3 overflow-y-auto rounded-[12px] border border-rec/50 bg-panel p-5 shadow-2xl">
          <D.Title className="flex items-center gap-2 text-[17px] font-bold">
            {p.when ? <CalendarClock size={18} className="text-gold" /> : <Send size={18} className="text-rec" />}
            {p.when ? `Schedule for ${p.when.toLocaleString()}?` : `Publish now to ${live.length} account${live.length === 1 ? '' : 's'}?`}
          </D.Title>
          <D.Description className="text-[12px] text-ink-3">
            “{p.file}” goes out exactly as below. {live.length ? 'This is public and can’t be unsent from ARK.' : ''}
          </D.Description>
          <div className="space-y-1.5">
            {p.dests.map((d) => (
              <div key={d.key} className="flex items-center gap-2 rounded-[7px] bg-panel-2 px-2.5 py-1.5 text-[13px]">
                <PlatformMark p={d.platform} size={20} />
                <b>{d.connection ? d.connection.account : PLATFORM_LABEL[d.platform]}</b>
                <span className="text-ink-3">{d.connection ? `${PLATFORM_LABEL[d.platform]} · ${privacyOf(d)}` : 'manual upload (only logged)'}</span>
              </div>
            ))}
          </div>
          {p.title && (
            <div className="text-[12px]">
              <span className="text-ink-3">YouTube title:</span> {p.title}
            </div>
          )}
          <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap rounded-[8px] border border-line bg-panel-2 p-2.5 font-sans text-[12px] text-ink-2">{p.caption}</pre>
          {p.coverMs != null && <div className="text-[12px] text-ink-3">Cover frame at {(p.coverMs / 1000).toFixed(2)} s</div>}
          <div className="flex justify-end gap-2">
            <D.Close asChild>
              <Button>Cancel</Button>
            </D.Close>
            <Button variant={p.when ? 'gold' : p.dests.some((d) => d.connection) ? 'danger' : 'dark'} disabled={p.busy} onClick={p.onConfirm}>
              {p.busy ? 'Sending…' : p.when ? 'Schedule' : live.length ? 'Publish now' : 'Log manual upload'}
            </Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

const STATUS_STYLE: Record<string, string> = {
  published: 'bg-payoff/15 text-payoff',
  scheduled: 'bg-setup/15 text-setup',
  uploading: 'bg-gold/15 text-gold',
  queued: 'bg-gold/15 text-gold',
  processing: 'bg-gold/15 text-gold',
  failed: 'bg-rec/15 text-rec',
  manual: 'bg-raised text-ink-2',
  cancelled: 'bg-raised text-ink-3',
};

function PostLog({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const posts = useQuery({
    queryKey: ['posts', brandId],
    queryFn: () => api.posts(brandId),
    refetchInterval: (q) => (q.state.data?.some((p) => ['queued', 'uploading', 'processing', 'scheduled'].includes(p.status)) ? 2000 : false),
  });
  const list: Post[] = posts.data ?? [];
  return (
    <div className="space-y-1.5 border-t border-line pt-3">
      <div className="text-[13px] font-semibold">Post log</div>
      {!list.length && <p className="text-[12px] text-ink-3">Nothing posted yet for this brand.</p>}
      {list.map((p) => (
        <div key={p.id} className="flex items-center gap-2 rounded-[7px] bg-panel-2 px-2 py-1.5 text-[12px]">
          <PlatformMark p={p.platform} size={18} />
          <span className="w-[110px] truncate font-semibold">{p.account ?? PLATFORM_LABEL[p.platform]}</span>
          <span className={cx('rounded px-1.5 py-0.5 text-[10px] font-bold uppercase', STATUS_STYLE[p.status])}>
            {p.status}
            {p.status === 'uploading' ? ` ${Math.round(p.progress * 100)}%` : ''}
          </span>
          <span className="truncate text-ink-3">
            {p.status === 'scheduled' && p.scheduled_at ? `for ${new Date(p.scheduled_at).toLocaleString()}` : new Date(p.ts).toLocaleString()}
          </span>
          {p.error && (
            <span className="truncate text-rec" title={p.error}>
              {p.error}
            </span>
          )}
          <div className="flex-1" />
          {p.url && (
            <a href={p.url} target="_blank" rel="noreferrer" className="text-gold hover:underline">
              Open
            </a>
          )}
          {p.status === 'failed' && p.connection_id && (
            <button onClick={() => api.retryPost(p.id).then(() => qc.invalidateQueries({ queryKey: ['posts'] }))} className="text-ink-2 hover:text-gold" title="Retry">
              <RotateCcw size={13} />
            </button>
          )}
          {p.status === 'scheduled' && !p.options.nativeSchedule && (
            <button onClick={() => confirm('Cancel this scheduled post?') && api.cancelPost(p.id).then(() => qc.invalidateQueries({ queryKey: ['posts'] }))} className="text-ink-3 hover:text-rec">
              Cancel
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

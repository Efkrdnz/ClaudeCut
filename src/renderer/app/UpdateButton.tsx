import { useEffect, useState } from 'react';
import { ArrowDownToLine, CheckCircle2, Loader2, RefreshCw, RotateCw } from 'lucide-react';
import type { UpdateState } from '@shared/update';
import { flushSave } from '../lib/edlStore';
import { cx } from '../ui';

/** Top-bar update control: checks GitHub Releases, downloads in the background, "Restart to update" when ready. */
export function UpdateButton() {
  const up = window.ark?.updates;
  const [s, setS] = useState<UpdateState | null>(null);
  const [justChecked, setJustChecked] = useState(false);

  useEffect(() => {
    if (!up) return;
    up.state().then(setS);
    return up.onStatus(setS);
  }, [up]);

  if (!up || !s || s.status === 'disabled') return null;

  const check = async () => {
    setJustChecked(true);
    await up.check();
    setTimeout(() => setJustChecked(false), 4000);
  };
  const install = async () => {
    await flushSave().catch(() => {});
    await up.install();
  };

  const base = 'flex h-9 items-center gap-2 rounded-[8px] px-3 text-[12px] font-semibold';
  if (s.status === 'ready')
    return (
      <button onClick={install} className={cx(base, 'btn-gold')} title={`Version ${s.version} is downloaded. ARK restarts and opens again in a few seconds; your edits and settings stay.`}>
        <RotateCw size={14} /> Restart to update · v{s.version}
      </button>
    );
  if (s.status === 'available')
    return (
      <button onClick={install} className={cx(base, 'btn-gold')} title="The portable exe can't update itself: this opens the download page. The installed version (Setup) updates in place.">
        <ArrowDownToLine size={14} /> v{s.version} available
      </button>
    );
  if (s.status === 'downloading')
    return (
      <div className={cx(base, 'border border-gold/50 text-gold')} title={`Downloading version ${s.version} in the background. Keep working.`}>
        <Loader2 size={14} className="animate-spin" /> Updating to v{s.version} · {Math.round((s.progress ?? 0) * 100)}%
      </div>
    );
  return (
    <button
      onClick={check}
      disabled={s.status === 'checking'}
      className={cx(base, 'border border-line bg-panel font-medium text-ink-3 hover:text-ink', s.status === 'error' && 'text-rec')}
      title={s.status === 'error' ? `Update check failed: ${s.error}. Click to try again.` : `ARK VIDEO ${s.current}. Click to check GitHub for a new version (it also checks every few hours).`}
    >
      {s.status === 'checking' ? <Loader2 size={13} className="animate-spin" /> : justChecked && s.status === 'none' ? <CheckCircle2 size={13} className="text-payoff" /> : <RefreshCw size={13} />}
      {s.status === 'checking' ? 'Checking…' : justChecked && s.status === 'none' ? 'Up to date' : `v${s.current}`}
    </button>
  );
}

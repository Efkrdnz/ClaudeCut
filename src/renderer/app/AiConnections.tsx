import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Bot, CheckCircle2, KeyRound, Loader2, Sparkles, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { Button, cx } from '../ui';

type Test = { ok: boolean; ms?: number; detail?: string; error?: string } | null;

function TestResult({ t }: { t: Test }) {
  if (!t) return null;
  return (
    <p className={cx('mt-1.5 flex items-start gap-1.5 rounded-[6px] px-2 py-1 text-[12px]', t.ok ? 'bg-payoff/10 text-payoff' : 'bg-rec/10 text-rec')} data-testid="ai-test-result">
      {t.ok ? <CheckCircle2 size={13} className="mt-0.5 shrink-0" /> : <XCircle size={13} className="mt-0.5 shrink-0" />}
      <span>{t.ok ? `Working · answered in ${((t.ms ?? 0) / 1000).toFixed(1)} s · ${t.detail ?? ''}` : t.error}</span>
    </p>
  );
}

/** Claude (through Claude Code on this PC, your subscription) and Gemini (API key): status + live test. */
export function AiConnections() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['ai'], queryFn: api.ai });
  const [testing, setTesting] = useState<'claude' | 'gemini' | 'fish' | null>(null);
  const [res, setRes] = useState<Record<string, Test>>({});
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const test = async (p: 'claude' | 'gemini' | 'fish') => {
    setTesting(p);
    setRes((r) => ({ ...r, [p]: null }));
    try {
      setRes((r) => ({ ...r, [p]: null }));
      const t = await api.testAi(p);
      setRes((r) => ({ ...r, [p]: t }));
    } catch (e) {
      setRes((r) => ({ ...r, [p]: { ok: false, error: (e as Error).message } }));
    } finally {
      setTesting(null);
      qc.invalidateQueries({ queryKey: ['ai'] });
      qc.invalidateQueries({ queryKey: ['usage'] });
    }
  };
  const saveKey = async () => {
    setErr(null);
    try {
      await api.saveSecret('GEMINI_API_KEY', key.trim());
      setKey('');
      await qc.invalidateQueries({ queryKey: ['ai'] });
      qc.invalidateQueries({ queryKey: ['vision'] });
      test('gemini');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const removeKey = async () => {
    if (!confirm('Remove the saved Gemini key?')) return;
    await api.deleteSecret('GEMINI_API_KEY');
    setRes((r) => ({ ...r, gemini: null }));
    qc.invalidateQueries({ queryKey: ['ai'] });
    qc.invalidateQueries({ queryKey: ['vision'] });
  };
  const d = q.data;
  const c = d?.claude;
  const g = d?.gemini;
  return (
    <div className="space-y-2" data-testid="ai-connections">
      {/* Claude */}
      <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-[#d97757] text-white">
            <Bot size={15} />
          </span>
          <div className="flex-1">
            <div className="text-[13px] font-semibold text-ink">Claude</div>
            <div className="text-[11px] text-ink-3">Plans edits, AutoCut, scripts. Uses Claude Code on this PC with your Claude subscription (no API key).</div>
          </div>
          <span className={cx('rounded-[5px] px-1.5 py-0.5 text-[11px] font-semibold', c?.available ? 'bg-payoff/15 text-payoff' : 'bg-rec/15 text-rec')} data-testid="claude-status">
            {c ? (c.available ? (c.via === 'cli' ? 'Claude Code found' : 'API key') : 'Not found') : '…'}
          </span>
        </div>
        {c?.available && <p className="mt-1.5 truncate font-mono text-[11px] text-ink-3" title={c.detail}>{c.detail}</p>}
        {c && !c.available && (
          <div className="mt-2 space-y-1 rounded-[6px] bg-raised/60 p-2 text-[12px] text-ink-2">
            <b className="text-ink">Set up Claude Code (once):</b>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>
                Open PowerShell and run: <code className="rounded bg-black/40 px-1 font-mono text-[11px] text-gold">irm https://claude.ai/install.ps1 | iex</code>
              </li>
              <li>
                Then run <code className="rounded bg-black/40 px-1 font-mono text-[11px] text-gold">claude</code> and log in with your Claude account (Pro/Max).
              </li>
              <li>Come back here and press Test.</li>
            </ol>
          </div>
        )}
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" disabled={testing === 'claude'} onClick={() => test('claude')}>
            {testing === 'claude' ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} {testing === 'claude' ? 'Asking Claude…' : 'Test'}
          </Button>
          <span className="text-[11px] text-ink-3">Sends one tiny request (a few tokens).</span>
        </div>
        <TestResult t={res.claude ?? null} />
      </div>

      {/* Gemini */}
      <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-[#4f8fd9] text-white">
            <KeyRound size={15} />
          </span>
          <div className="flex-1">
            <div className="text-[13px] font-semibold text-ink">Gemini</div>
            <div className="text-[11px] text-ink-3">Watches footage: finds moments and objects, transcribes. Needs a Gemini API key (aistudio.google.com).</div>
          </div>
          <span className={cx('rounded-[5px] px-1.5 py-0.5 text-[11px] font-semibold', g && g.key !== 'missing' ? 'bg-payoff/15 text-payoff' : 'bg-rec/15 text-rec')} data-testid="gemini-status">
            {g ? (g.key === 'env' ? 'Key from .env' : g.key === 'stored' ? 'Key saved' : 'No key') : '…'}
          </span>
        </div>
        {g && g.key !== 'missing' && <p className="mt-1.5 text-[11px] text-ink-3">Model: {g.model}</p>}
        {g?.key !== 'env' && (
          <div className="mt-2 flex gap-1.5">
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder={g?.key === 'stored' ? 'Paste a new key to replace the saved one' : 'Paste your Gemini API key'}
              className="field h-8 flex-1 px-2 font-mono text-[12px]"
              aria-label="Gemini API key"
            />
            <Button size="sm" variant="gold" disabled={key.trim().length < 20} onClick={saveKey}>
              Save
            </Button>
          </div>
        )}
        {d && !d.canStore && <p className="mt-1 text-[11px] text-ink-3">Saving keys works in the desktop app; here, put GEMINI_API_KEY in .env.</p>}
        {err && <p className="mt-1 text-[11px] text-rec">{err}</p>}
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" disabled={testing === 'gemini' || g?.key === 'missing'} onClick={() => test('gemini')}>
            {testing === 'gemini' ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} {testing === 'gemini' ? 'Asking Gemini…' : 'Test'}
          </Button>
          {g?.key === 'stored' && (
            <button onClick={removeKey} className="text-[11px] text-ink-3 underline hover:text-rec">
              remove key
            </button>
          )}
          <span className="text-[11px] text-ink-3">Stored encrypted with your Windows account; only sent to Google.</span>
        </div>
        <TestResult t={res.gemini ?? null} />
      </div>

      <FishCard canStore={!!d?.canStore} keySource={d?.fish.key} testing={testing === 'fish'} result={res.fish ?? null} onTest={() => test('fish')} onChanged={() => (setRes((r) => ({ ...r, fish: null })), qc.invalidateQueries({ queryKey: ['ai'] }), qc.invalidateQueries({ queryKey: ['fish-voices'] }))} />
    </div>
  );
}

/** Fish Audio (API key): AI voices, including your own cloned voice. */
function FishCard({ canStore, keySource, testing, result, onTest, onChanged }: { canStore: boolean; keySource?: 'env' | 'stored' | 'missing'; testing: boolean; result: Test; onTest: () => void; onChanged: () => void }) {
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    try {
      await api.saveSecret('FISH_API_KEY', key.trim());
      setKey('');
      onChanged();
      onTest();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const remove = async () => {
    if (!confirm('Remove the saved Fish Audio key?')) return;
    await api.deleteSecret('FISH_API_KEY');
    onChanged();
  };
  return (
    <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]" data-testid="fish-connection">
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-[#2bb3a3] text-white">
          <AudioLines size={15} />
        </span>
        <div className="flex-1">
          <div className="text-[13px] font-semibold text-ink">Fish Audio</div>
          <div className="text-[11px] text-ink-3">AI voice-overs with thousands of voices, or your own cloned voice. Needs an API key (fish.audio → API keys).</div>
        </div>
        <span className={cx('rounded-[5px] px-1.5 py-0.5 text-[11px] font-semibold', keySource && keySource !== 'missing' ? 'bg-payoff/15 text-payoff' : 'bg-raised text-ink-3')} data-testid="fish-status">
          {keySource ? (keySource === 'env' ? 'Key from .env' : keySource === 'stored' ? 'Key saved' : 'Optional') : '…'}
        </span>
      </div>
      {keySource !== 'env' && (
        <div className="mt-2 flex gap-1.5">
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder={keySource === 'stored' ? 'Paste a new key to replace the saved one' : 'Paste your Fish Audio API key'}
            className="field h-8 flex-1 px-2 font-mono text-[12px]"
            aria-label="Fish Audio API key"
          />
          <Button size="sm" variant="gold" disabled={key.trim().length < 16} onClick={save}>
            Save
          </Button>
        </div>
      )}
      {!canStore && <p className="mt-1 text-[11px] text-ink-3">Saving keys works in the desktop app; here, put FISH_API_KEY in .env.</p>}
      {err && <p className="mt-1 text-[11px] text-rec">{err}</p>}
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" disabled={testing || !keySource || keySource === 'missing'} onClick={onTest}>
          {testing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} {testing ? 'Checking…' : 'Test'}
        </Button>
        {keySource === 'stored' && (
          <button onClick={remove} className="text-[11px] text-ink-3 underline hover:text-rec">
            remove key
          </button>
        )}
        <span className="text-[11px] text-ink-3">Stored encrypted; only sent to Fish Audio. Pick Fish voices wherever you choose an AI voice.</span>
      </div>
      <TestResult t={result} />
    </div>
  );
}

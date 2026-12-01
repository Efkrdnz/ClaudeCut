import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, Plus, Trash2 } from 'lucide-react';
import type { Brand, VoiceCheckResult } from '@shared/types';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { BrandMark } from '../../app/BrandMark';
import { Button, cx, Empty } from '../../ui';

export function BrandModule() {
  const { data: brands = [] } = useQuery({ queryKey: ['brands'], queryFn: api.brands });
  const { selectedBrandId, openBrand, brandId } = useUi();
  const qc = useQueryClient();
  const current = brands.find((b) => b.id === (selectedBrandId ?? brandId)) ?? brands[0];

  const create = useMutation({
    mutationFn: () => api.createBrand({ name: `New brand ${brands.length + 1}` }),
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: ['brands'] });
      openBrand(b.id);
    },
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-1.5 overflow-x-auto border-b border-line p-2">
        {brands.map((b) => (
          <button
            key={b.id}
            onClick={() => openBrand(b.id)}
            className={cx(
              'flex h-9 shrink-0 items-center gap-2 rounded-[8px] border px-2 text-[12px] font-semibold',
              b.id === current?.id ? 'border-gold bg-raised text-gold' : 'border-line bg-panel-2 text-ink-2 hover:text-ink',
            )}
          >
            <BrandMark brand={b} size={20} />
            {b.name}
          </button>
        ))}
        <Button size="sm" className="h-9 shrink-0" onClick={() => create.mutate()}>
          <Plus size={14} /> Brand
        </Button>
      </div>
      {current ? <BrandEditor key={current.id} brand={current} /> : <Empty title="No brands">Create one to start.</Empty>}
    </div>
  );
}

function BrandEditor({ brand }: { brand: Brand }) {
  const qc = useQueryClient();
  const { setBrand, brandId, openBrand } = useUi();
  const [draft, setDraft] = useState(brand);
  const dirty = JSON.stringify(draft) !== JSON.stringify(brand);
  useEffect(() => setDraft(brand), [brand]);

  const save = useMutation({
    mutationFn: () => api.updateBrand(brand.id, draft),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['brands'] }),
  });
  const del = useMutation({
    mutationFn: () => api.deleteBrand(brand.id),
    onSuccess: () => {
      if (brandId === brand.id) setBrand(null);
      openBrand(null);
      qc.invalidateQueries({ queryKey: ['brands'] });
    },
  });

  const set = <K extends keyof Brand>(k: K, v: Brand[K]) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
      <div className="flex items-center gap-3">
        <BrandMark brand={draft} size={44} />
        <div className="min-w-0 flex-1">
          <input value={draft.name} onChange={(e) => set('name', e.target.value)} className="w-full bg-transparent text-[17px] font-semibold outline-none focus:underline" />
          <div className="font-mono text-[12px] text-ink-3">{draft.slug}</div>
        </div>
        <Button size="sm" variant={brandId === brand.id ? 'gold' : 'dark'} onClick={() => setBrand(brand.id)} title="Filter the whole app to this brand">
          <Eye size={13} /> {brandId === brand.id ? 'Showing' : 'Show Brand'}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Logo mark (text or image URL)">
          <input value={draft.logo ?? ''} onChange={(e) => set('logo', e.target.value)} className="field h-9 w-full px-2.5" />
        </Field>
        <Field label="Slug">
          <input value={draft.slug} onChange={(e) => set('slug', e.target.value)} className="field h-9 w-full px-2.5 font-mono text-[12px]" />
        </Field>
        <Field label="Primary colour">
          <ColorInput value={draft.colors.primary} onChange={(v) => set('colors', { ...draft.colors, primary: v })} />
        </Field>
        <Field label="Accent colour">
          <ColorInput value={draft.colors.accent} onChange={(v) => set('colors', { ...draft.colors, accent: v })} />
        </Field>
        <Field label="Heading font">
          <input value={draft.fonts.heading} onChange={(e) => set('fonts', { ...draft.fonts, heading: e.target.value })} className="field h-9 w-full px-2.5" />
        </Field>
        <Field label="Body font">
          <input value={draft.fonts.body} onChange={(e) => set('fonts', { ...draft.fonts, body: e.target.value })} className="field h-9 w-full px-2.5" />
        </Field>
      </div>

      <Field label="Brand voice (markdown)">
        <textarea
          value={draft.voice_md}
          onChange={(e) => set('voice_md', e.target.value)}
          rows={9}
          className="field w-full resize-y p-2.5 font-mono text-[12px] leading-relaxed"
        />
      </Field>

      <div className="flex gap-2">
        <Button variant="gold" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          <Check size={14} /> {save.isPending ? 'Saving…' : dirty ? 'Save brand' : 'Saved'}
        </Button>
        <div className="flex-1" />
        <Button variant="ghost" onClick={() => confirm(`Delete brand “${brand.name}”?`) && del.mutate()}>
          <Trash2 size={14} /> Delete
        </Button>
      </div>

      <VoiceCheck brand={brand} />
    </div>
  );
}

function VoiceCheck({ brand }: { brand: Brand }) {
  const [script, setScript] = useState('');
  const qc = useQueryClient();
  const check = useMutation<VoiceCheckResult>({
    mutationFn: () => api.voiceCheck(brand.id, script),
    onSettled: () => qc.invalidateQueries({ queryKey: ['usage'] }),
  });
  const r = check.data;
  const apply = (orig: string, next: string) => setScript((s) => s.replace(orig, next));

  return (
    <div className="space-y-2.5 rounded-[10px] border border-line bg-panel-2 p-3">
      <div className="text-[14px] font-semibold">Check Against Voice</div>
      <textarea
        value={script}
        onChange={(e) => setScript(e.target.value)}
        rows={5}
        placeholder="Paste a script; Claude scores it against this brand's voice and suggests line rewrites."
        className="field w-full resize-y p-2.5 text-[13px] leading-relaxed"
      />
      <Button variant="gold" disabled={!script.trim() || check.isPending} onClick={() => check.mutate()}>
        {check.isPending ? 'Checking with Claude…' : 'Check Against Voice'}
      </Button>
      {check.error && <p className="text-[12px] text-rec">{(check.error as Error).message}</p>}
      {r && (
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Score value={r.score} />
            <p className="text-[13px] text-ink-2">{r.summary}</p>
          </div>
          {r.rewrites.map((w, i) => (
            <div key={i} className="rounded-[8px] border border-line bg-panel p-2.5 text-[12px]">
              <p className="text-ink-3 line-through">{w.original}</p>
              <p className="mt-1 text-ink">{w.rewrite}</p>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span className="text-ink-3">{w.reason}</span>
                <Button size="sm" disabled={!script.includes(w.original)} onClick={() => apply(w.original, w.rewrite)}>
                  {script.includes(w.original) ? 'Apply' : 'Applied'}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Score({ value }: { value: number }) {
  const color = value >= 85 ? 'var(--color-payoff)' : value >= 60 ? 'var(--color-gold)' : 'var(--color-cta)';
  return (
    <div
      className="grid h-14 w-14 shrink-0 place-items-center rounded-full text-[16px] font-bold"
      style={{ background: `conic-gradient(${color} ${value * 3.6}deg, var(--color-raised) 0)` }}
    >
      <span className="grid h-11 w-11 place-items-center rounded-full bg-panel-2">{value}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-medium text-ink-3">{label}</span>
      {children}
    </label>
  );
}

function ColorInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <div className="field flex h-9 items-center gap-2 px-1.5">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-6 w-8 cursor-pointer rounded bg-transparent" />
      <input value={value} onChange={(e) => onChange(e.target.value)} className="w-full bg-transparent font-mono text-[12px] outline-none" />
    </div>
  );
}

import { Suspense, useEffect, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ModuleId, PaneLayout, Project } from '@shared/types';
import { api } from '../lib/api';
import { useUi, type PaneKey } from '../lib/store';
import { cx, Select } from '../ui';
import { MODULES, moduleById } from './modules';

const PANES: { key: PaneKey; label: string }[] = [
  { key: 'left', label: 'Left' },
  { key: 'middle', label: 'Middle' },
  { key: 'right', label: 'Right' },
];

export function Workspace({ project }: { project: Project }) {
  const qc = useQueryClient();
  const { focusedPane, focus, _setOpenModule } = useUi();
  const [maxed, setMaxed] = useState<PaneKey | null>(null);

  const save = useMutation({
    mutationFn: (layout: PaneLayout) => api.updateProject(project.id, { layout }),
    onMutate: (layout) => {
      // optimistic: layout changes feel instant
      qc.setQueryData<Project[]>(['projects'], (old) => old?.map((p) => (p.id === project.id ? { ...p, layout } : p)));
    },
  });

  const setPane = (key: PaneKey, m: ModuleId) => save.mutate({ ...project.layout, [key]: m });

  // Sidebar clicks land in the focused pane (or reveal the pane that already shows it).
  useEffect(() => {
    _setOpenModule((m, opts) => {
      const s = useUi.getState();
      const already = PANES.find((p) => project.layout[p.key] === m);
      if (already) return s.focus(already.key);
      let target = s.focusedPane;
      if (opts?.besides) target = (['middle', 'right', 'left'] as PaneKey[]).find((k) => k !== opts.besides)!;
      setPane(target, m);
      s.focus(target);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, project.layout]);

  return (
    <main
      className={cx(
        'grid min-w-0 flex-1 gap-2 p-2',
        maxed ? 'grid-cols-1' : 'grid-cols-[minmax(300px,0.8fr)_minmax(420px,1.25fr)_minmax(360px,1fr)]',
      )}
    >
      {PANES.filter((p) => !maxed || p.key === maxed).map(({ key, label }) => {
        const mod = moduleById(project.layout[key]);
        const Comp = mod.component;
        const isFocused = focusedPane === key;
        return (
          <section
            key={key}
            onMouseDownCapture={() => focus(key)}
            className={cx('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border bg-panel', isFocused ? 'border-gold/40' : 'border-line')}
          >
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-2.5">
              <span
                className={cx(
                  'grid h-8 min-w-[64px] place-items-center rounded-[7px] px-3 text-[12px] font-semibold',
                  isFocused ? 'btn-gold' : 'border border-gold/50 text-gold',
                )}
              >
                {label}
              </span>
              <Select className="w-[170px]" value={mod.id} onChange={(e) => setPane(key, e.target.value as ModuleId)} aria-label={`${label} pane module`}>
                {MODULES.filter((m) => m.id !== 'autocut').map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
              <div className="flex-1" />
              <button
                onClick={() => setMaxed(maxed ? null : key)}
                title={maxed ? 'Show all three panes' : 'Maximize this pane'}
                className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-3 hover:bg-raised hover:text-ink"
              >
                {maxed ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <Suspense fallback={<div className="grid h-full place-items-center text-[12px] text-ink-3">Loading…</div>}>
                <Comp />
              </Suspense>
            </div>
          </section>
        );
      })}
    </main>
  );
}

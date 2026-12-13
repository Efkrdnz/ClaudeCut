import * as DM from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clapperboard, Folder, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import type { Brand, Project } from '@shared/types';
import { api } from '../lib/api';
import { useUi } from '../lib/store';
import { cx } from '../ui';
import { BrandMark } from './BrandMark';
import { AddConnectionDialog } from './AddConnectionDialog';
import { UpdateButton } from './UpdateButton';
import { useState } from 'react';

const menu =
  'z-50 min-w-[300px] rounded-[10px] border border-line bg-panel p-1.5 shadow-2xl shadow-black/50 data-[state=open]:animate-in';
const item =
  'flex cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-[13px] outline-none data-[highlighted]:bg-raised';

export function TopBar({ project, projects }: { project: Project | null; projects: Project[] }) {
  const mode = useUi((s) => s.mode);
  return (
    <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-panel-2 px-3">
      <div className="mr-2 flex items-center gap-2 text-[13px] font-bold tracking-[0.08em]">
        <span className="grid h-6 w-6 place-items-center rounded-[6px] btn-gold">
          <Clapperboard size={13} />
        </span>
        ARK VIDEO
      </div>
      <ModeSwitch />
      {mode === 'studio' ? <BrandMenu /> : <ConnectionsButton />}
      <ProjectMenu project={project} projects={projects} />
      <TokenMeter />
      <div className="flex-1" />
      <UpdateButton />
    </header>
  );
}

/** Editor = just the video editor. Studio = the whole reel workflow (swipe, scripts, filming, publishing). */
function ModeSwitch() {
  const { mode, setMode } = useUi();
  return (
    <div className="flex h-9 items-center rounded-[8px] border border-line bg-panel p-0.5 text-[12px] font-semibold" role="tablist" aria-label="App mode">
      {(
        [
          ['editor', 'Editor', 'Just the video editor: import a video, cut it, talk to the AI, export'],
          ['studio', 'Studio', 'The full reel workflow: swipe, scripts, filming, HeyGen, publishing'],
        ] as const
      ).map(([m, label, tip]) => (
        <button
          key={m}
          role="tab"
          aria-selected={mode === m}
          title={tip}
          onClick={() => setMode(m)}
          className={cx('h-full rounded-[6px] px-3', mode === m ? 'btn-gold' : 'text-ink-3 hover:text-ink')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ConnectionsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="Claude, Gemini, AI vision pack, HeyGen, storage"
        className="flex h-9 items-center gap-2 rounded-[8px] border border-line bg-panel px-3 text-[13px] font-medium hover:bg-raised"
      >
        <Settings size={14} className="text-ink-2" /> Settings
      </button>
      <AddConnectionDialog open={open} onOpenChange={setOpen} brand={null} />
    </>
  );
}

function BrandMenu() {
  const { data: brands = [] } = useQuery({ queryKey: ['brands'], queryFn: api.brands });
  const { brandId, setBrand, openModule, openBrand } = useUi();
  const [connOpen, setConnOpen] = useState(false);
  const active = brands.find((b) => b.id === brandId) ?? null;
  return (
    <>
      <DM.Root>
        <DM.Trigger className="flex h-9 items-center gap-2 rounded-[8px] border border-gold/70 bg-panel px-2.5 text-[13px] font-semibold text-gold outline-none hover:bg-raised">
          {active ? <BrandMark brand={active} size={22} /> : <AllMark />}
          <span className="max-w-[140px] truncate">{active ? active.name.toUpperCase() : 'ALL BRANDS'}</span>
          <ChevronDown size={14} className="text-ink-2" />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content className={menu} sideOffset={6} align="start">
            <DM.Item className={item} onSelect={() => setBrand(null)}>
              <AllMark />
              <span className="flex-1">All brands / none</span>
              <span className="text-[11px] text-ink-3">No brand filter</span>
            </DM.Item>
            <DM.Label className="px-2.5 pb-1 pt-2.5 text-[10px] font-semibold tracking-[0.12em] text-ink-3">MY BRANDS</DM.Label>
            {brands.map((b: Brand) => (
              <DM.Item
                key={b.id}
                className={cx(item, b.id === brandId && 'bg-raised text-gold shadow-[inset_3px_0_0_var(--color-gold)]')}
                onSelect={() => setBrand(b.id)}
              >
                <BrandMark brand={b} size={24} />
                <span className="flex-1 font-semibold">{b.name}</span>
                <span className="text-[11px] text-ink-3">{b.slug}</span>
              </DM.Item>
            ))}
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 border-t border-line pt-1.5">
              <DM.Item
                className="btn-dark flex h-9 cursor-pointer items-center justify-center rounded-[7px] text-[12px] font-semibold outline-none"
                onSelect={() => {
                  openBrand(brandId);
                  openModule('brand');
                }}
              >
                Manage Brands
              </DM.Item>
              <DM.Item
                className="btn-dark flex h-9 cursor-pointer items-center justify-center rounded-[7px] text-[12px] font-semibold outline-none"
                onSelect={() => setConnOpen(true)}
              >
                Add Connection
              </DM.Item>
            </div>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <AddConnectionDialog open={connOpen} onOpenChange={setConnOpen} brand={active} />
    </>
  );
}

function AllMark() {
  return <span className="grid h-[22px] w-[22px] place-items-center rounded-[5px] bg-raised text-[9px] font-bold text-ink-2">All</span>;
}

function ProjectMenu({ project, projects }: { project: Project | null; projects: Project[] }) {
  const { setProject, brandId, selectTimeline } = useUi();
  const qc = useQueryClient();
  const create = async () => {
    const editor = useUi.getState().mode === 'editor';
    const names = new Set(projects.map((p) => p.name));
    let n = projects.length + 1;
    while (names.has(`${editor ? 'Project' : 'Swipe IG'} ${n}`)) n++;
    const name = prompt('Name the new project', `${editor ? 'Project' : 'Swipe IG'} ${n}`)?.trim();
    if (!name) return;
    const p = await api.createProject(name, brandId);
    await qc.invalidateQueries({ queryKey: ['projects'] });
    selectTimeline(null);
    setProject(p.id);
  };
  const rename = async () => {
    if (!project) return;
    const name = prompt('Rename the project', project.name)?.trim();
    if (!name || name === project.name) return;
    await api.updateProject(project.id, { name });
    qc.invalidateQueries({ queryKey: ['projects'] });
  };
  const remove = async () => {
    if (!project) return;
    const seqs = await api.timelines(project.id).catch(() => []);
    const ok = confirm(
      `Delete the project “${project.name}”?\n\nThis deletes its ${seqs.length} sequence${seqs.length === 1 ? '' : 's'}, their exports and the media imported into it (files another project also uses are kept). This can’t be undone.`,
    );
    if (!ok) return;
    await api.deleteProject(project.id);
    const next = projects.find((p) => p.id !== project.id);
    selectTimeline(null);
    setProject(next?.id ?? null);
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['assets'] });
  };
  return (
    <DM.Root>
      <DM.Trigger data-testid="project-menu" className="flex h-9 items-center gap-2 rounded-[8px] border border-line bg-panel px-3 text-[13px] font-medium outline-none hover:bg-raised">
        <Folder size={14} className="text-ink-2" />
        <span className="max-w-[200px] truncate">{project?.name ?? 'No project'}</span>
        <ChevronDown size={14} className="text-ink-2" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content className={cx(menu, 'max-h-[70vh] overflow-y-auto')} sideOffset={6} align="start">
          {projects.map((p) => (
            <DM.Item
              key={p.id}
              className={cx(item, p.id === project?.id && 'text-gold')}
              onSelect={() => {
                if (p.id === project?.id) return;
                selectTimeline(null);
                setProject(p.id);
              }}
            >
              <Folder size={14} />
              {p.name}
            </DM.Item>
          ))}
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Item className={item} onSelect={create} data-testid="project-new">
            <Plus size={14} /> New project
          </DM.Item>
          {project && (
            <>
              <DM.Item className={item} onSelect={rename} data-testid="project-rename">
                <Pencil size={14} /> Rename “{project.name}”
              </DM.Item>
              <DM.Item className={cx(item, 'text-rec data-[highlighted]:text-rec')} onSelect={remove} data-testid="project-delete">
                <Trash2 size={14} /> Delete “{project.name}”…
              </DM.Item>
            </>
          )}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

function TokenMeter() {
  const { data } = useQuery({ queryKey: ['usage'], queryFn: api.usage, refetchInterval: 15_000 });
  const used = data?.used ?? 0;
  const budget = data?.budget ?? 400_000;
  const pct = Math.min(100, Math.round((used / budget) * 100));
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const tip = data ? Object.entries(data.byProvider).map(([p, n]) => `${p}: ${n.toLocaleString()} tokens`).join('\n') || 'No AI calls this month' : '';
  return (
    <div title={`AI tokens this month\n${tip}`} className="flex h-9 items-center gap-2.5 rounded-[8px] border border-line bg-panel px-3 font-mono text-[12px] text-ink-2">
      <div className="h-1.5 w-12 overflow-hidden rounded-full bg-raised">
        <div className={cx('h-full', pct > 85 ? 'bg-rec' : 'bg-gold')} style={{ width: `${Math.max(pct, 2)}%` }} />
      </div>
      <span className="text-ink">{pct}%</span>
      <span>
        {used.toLocaleString()} / {k(budget)}
      </span>
    </div>
  );
}

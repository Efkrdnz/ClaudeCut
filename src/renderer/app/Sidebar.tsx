import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  Clapperboard,
  FileText,
  Inbox,
  LayoutTemplate,
  Library,
  ListVideo,
  MonitorPlay,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  PenTool,
  Rocket,
  ScrollText,
  Scissors,
  Send,
  Image,
  SlidersHorizontal,
  TrendingUp,
  UserRound,
  Video,
  type LucideIcon,
} from 'lucide-react';
import type { ModuleId, Project } from '@shared/types';
import { api } from '../lib/api';
import { useUi } from '../lib/store';
import { cx } from '../ui';

interface Item {
  label: string;
  module: ModuleId;
  icon: LucideIcon;
  tag?: string; // right-aligned group label on the group's head item
}

// BUILD_PROMPT §1 sidebar groups
const GROUPS: Item[][] = [
  [
    { label: 'Studio', module: 'studio', icon: Video, tag: 'Create' },
    { label: 'ATEM', module: 'atem', icon: MonitorPlay },
    { label: 'Scripts', module: 'scripts', icon: FileText },
    { label: 'Teleprompter', module: 'teleprompter', icon: ScrollText },
    { label: 'Film Queue', module: 'filmqueue', icon: ListVideo },
    { label: 'Intake', module: 'intake', icon: Inbox },
  ],
  [
    { label: 'Timeline', module: 'timeline', icon: SlidersHorizontal, tag: 'Edit' },
    { label: 'AutoCut', module: 'timeline', icon: Scissors },
    { label: 'Library', module: 'library', icon: Library },
  ],
  [
    { label: 'Templates', module: 'thumbnail', icon: LayoutTemplate, tag: 'Design' },
    { label: 'Thumbnail', module: 'thumbnail', icon: Image },
    { label: 'Brand', module: 'brand', icon: Palette },
  ],
  [
    { label: 'Swipe', module: 'swipe', icon: TrendingUp, tag: 'Grow' },
    { label: 'Viral Studio', module: 'swipe', icon: Rocket },
  ],
  [{ label: 'Release', module: 'deliver', icon: Send, tag: 'Deliver' }],
  [
    { label: 'AI Tools', module: 'avatar', icon: Bot, tag: 'AI' },
    { label: 'Avatar', module: 'avatar', icon: UserRound },
    { label: 'Whiteboard', module: 'whiteboard', icon: PenTool },
  ],
];

export function Sidebar({ project }: { project: Project | null }) {
  const { openModule, focusedPane } = useUi();
  const qc = useQueryClient();
  const collapsed = project?.layout.collapsed ?? false;
  const active = project?.layout[focusedPane];
  const toggle = useMutation({
    mutationFn: () => api.updateProject(project!.id, { layout: { ...project!.layout, collapsed: !collapsed } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  });

  return (
    <nav className={cx('flex shrink-0 flex-col border-r border-line bg-panel-2 transition-[width]', collapsed ? 'w-[52px]' : 'w-[200px]')}>
      <button
        onClick={() => project && toggle.mutate()}
        className="flex h-10 items-center gap-2 border-b border-line px-4 text-[12px] text-ink-3 hover:text-ink"
        title={collapsed ? 'Expand' : 'Collapse'}
      >
        {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        {!collapsed && 'Collapse'}
      </button>
      <div className="flex-1 overflow-y-auto py-1.5">
        {GROUPS.map((g, gi) => (
          <div key={gi} className={cx('px-1.5 py-1', gi > 0 && 'border-t border-line-soft')}>
            {g.map((it) => {
              const Icon = it.icon;
              const on = active === it.module && (!it.tag || g.length === 1);
              return (
                <button
                  key={it.label}
                  onClick={() => openModule(it.module)}
                  title={collapsed ? it.label : undefined}
                  className={cx(
                    'flex h-9 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px]',
                    it.tag ? 'font-semibold' : 'text-ink-2',
                    on ? 'bg-raised text-gold' : 'hover:bg-raised hover:text-ink',
                  )}
                >
                  <Icon size={16} className={cx('shrink-0', on ? 'text-gold' : it.tag ? 'text-ink' : 'text-ink-3')} />
                  {!collapsed && <span className="flex-1 truncate">{it.label}</span>}
                  {!collapsed && it.tag && <span className="text-[11px] font-normal text-ink-3">{it.tag}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {!collapsed && (
        <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-[11px] text-ink-3">
          <Clapperboard size={13} /> v0.1 · Slices 1–5
        </div>
      )}
    </nav>
  );
}

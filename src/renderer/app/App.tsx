import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useUi } from '../lib/store';
import { TopBar } from './TopBar';
import { Sidebar } from './Sidebar';
import { Workspace } from './Workspace';
import { TimelineModule } from '../modules/timeline/TimelineList';

function FirstProject({ onMade }: { onMade(id: string): void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('My first project');
  const make = async () => {
    const p = await api.createProject(name.trim() || 'Project 1', useUi.getState().brandId);
    await qc.invalidateQueries({ queryKey: ['projects'] });
    onMade(p.id);
  };
  return (
    <div className="grid h-full place-items-center">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          make();
        }}
        className="flex w-[360px] flex-col gap-3 rounded-[12px] border border-line bg-panel-2 p-5"
      >
        <div className="text-[16px] font-bold">New project</div>
        <input value={name} onChange={(e) => setName(e.target.value)} className="field h-9 px-2.5 text-[13px]" aria-label="Project name" autoFocus />
        <button className="btn-gold h-9 rounded-[8px] text-[13px] font-semibold" data-testid="first-project">
          Create
        </button>
      </form>
    </div>
  );
}

export function App() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const { projectId, setProject, mode } = useUi();

  useEffect(() => {
    const list = projects.data;
    if (list?.length && !list.some((p) => p.id === projectId)) setProject(list[0].id);
  }, [projects.data, projectId, setProject]);

  const project = projects.data?.find((p) => p.id === projectId) ?? null;

  return (
    <div className="flex h-full flex-col">
      <TopBar project={project} projects={projects.data ?? []} />
      {mode === 'editor' ? (
        // Editor mode: just the video editor, full window.
        <main className="min-h-0 flex-1 p-2">
          <section className="h-full overflow-hidden rounded-[10px] border border-line bg-panel">
            {project ? <TimelineModule /> : projects.isFetched && !projects.data?.length ? <FirstProject onMade={setProject} /> : null}
          </section>
        </main>
      ) : (
        <div className="flex min-h-0 flex-1">
          <Sidebar project={project} />
          {project ? <Workspace project={project} /> : <div className="flex-1" />}
        </div>
      )}
    </div>
  );
}

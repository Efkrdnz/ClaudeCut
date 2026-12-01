import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useUi } from '../lib/store';
import { TopBar } from './TopBar';
import { Sidebar } from './Sidebar';
import { Workspace } from './Workspace';
import { TimelineModule } from '../modules/timeline/TimelineList';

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
          <section className="h-full overflow-hidden rounded-[10px] border border-line bg-panel">{project && <TimelineModule />}</section>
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

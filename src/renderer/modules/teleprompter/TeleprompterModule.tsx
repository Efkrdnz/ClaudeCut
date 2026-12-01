import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { useStudio } from '../../lib/studio';
import { Select } from '../../ui';
import { Teleprompter } from './Teleprompter';

/** Teleprompter pane: follows the session being filmed, else the open script. */
export function TeleprompterModule() {
  const { selectedScriptId, selectScript, brandId } = useUi();
  const sessionId = useStudio((s) => s.sessionId);
  const session = useQuery({ queryKey: ['session', sessionId], queryFn: () => api.session(sessionId!), enabled: !!sessionId });
  const scripts = useQuery({ queryKey: ['scripts', brandId, ''], queryFn: () => api.scripts(brandId, '') });
  const scriptId = session.data?.script_id ?? selectedScriptId;
  return (
    <div className="flex h-full flex-col">
      {!sessionId && (
        <div className="shrink-0 border-b border-line p-2">
          <Select value={scriptId ?? ''} onChange={(e) => selectScript(e.target.value || null)} aria-label="Prompter script">
            <option value="">Pick a script…</option>
            {(scripts.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} (kit {s.kit_id})
              </option>
            ))}
          </Select>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <Teleprompter scriptId={scriptId} />
      </div>
    </div>
  );
}

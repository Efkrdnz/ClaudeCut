import type { EditPlan } from '../../shared/fxbuild';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** For Claude's turns: what happened to its plan. */
  status?: 'applied' | 'dismissed' | 'pending' | 'answer' | 'error';
  plan?: unknown;
}

/** The chat so far, compact: the editor's words, Claude's replies and what came of each plan. */
export function historyText(h: ChatTurn[] = []): string {
  if (!h.length) return '(this is the first message)';
  const turns = h.slice(-14);
  return turns
    .map((t, i) => {
      if (t.role === 'user') return `Editor: "${t.text.slice(0, 600).replace(/"/g, '“')}"`;
      const st = { applied: 'applied', dismissed: 'not applied (the editor dismissed it)', pending: 'not applied yet', answer: 'no change', error: 'failed' }[t.status ?? 'answer'];
      // only the latest plans in full: older ones by their summary
      const recent = i >= turns.length - 4;
      const p = t.plan as EditPlan | undefined;
      const plan = p && !p.ask ? (recent ? ` Plan: ${JSON.stringify({ understood: p.understood, trigger: p.trigger, actions: p.actions?.map(({ mg, custom, ...a }) => ({ ...a, ...(mg ? { graphic: mg.name ?? 'designed' } : {}), ...(custom ? { custom_transition: custom.name } : {}) })), operation: p.operation, target_object: p.target_object }).slice(0, 2500)}` : ` Plan: ${p.understood}`) : '';
      return `You: "${t.text.slice(0, 600).replace(/"/g, '“')}" [${st}]${plan}`;
    })
    .join('\n');
}

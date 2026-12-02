/** Claude designs custom transitions from a description (optionally changing an existing one). */
import { readResource } from '../config';
import { claudeJson } from './claude';
import { sanitizeTransDef } from '../../shared/presets';
import { TRANS_STYLES } from '../../shared/transitions';
import type { TransDef } from '../../shared/fx';

export interface DesignedTransition {
  def: TransDef;
  duration: number;
  explanation: string;
}

export async function designTransition(description: string, base?: { def: TransDef; duration: number } | null): Promise<DesignedTransition> {
  const examples = TRANS_STYLES.filter((s) => ['whip-left', 'spin', 'zoom-punch', 'camera-flash', 'drop-in', 'glitch'].includes(s.id))
    .map((s) => `- ${s.def.name}: ${JSON.stringify(s.def)}`)
    .join('\n');
  const prompt = readResource('prompts/transition-designer.md')
    .replace('{{DESCRIPTION}}', description.replace(/"/g, '“'))
    .replace('{{BASE}}', base ? `\nChange this existing transition (keep what the request doesn't mention):\n${JSON.stringify({ ...base.def, duration: base.duration })}\n` : '')
    .replace('{{EXAMPLES}}', examples);
  const r = await claudeJson<TransDef & { duration: number; explanation: string }>({
    task: 'transition-designer',
    tier: 'smart',
    timeoutMs: 3 * 60_000,
    system: 'You are a motion designer inside a video editing app. You answer only with the structured transition.',
    prompt,
    schema: JSON.parse(readResource('schemas/transition.json')),
    validate: (x) => {
      try {
        sanitizeTransDef(x);
        return null;
      } catch (e) {
        return `Invalid transition: ${(e as Error).message.slice(0, 300)}`;
      }
    },
  });
  return { def: sanitizeTransDef(r), duration: Math.max(0.15, Math.min(3, r.duration || 0.6)), explanation: r.explanation ?? '' };
}

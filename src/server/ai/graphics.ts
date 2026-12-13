/** Claude designs motion graphics from a description (optionally changing an existing one). */
import { readResource } from '../config';
import { claudeJson } from './claude';
import { MG_ANIMS, MG_EASES, MG_FONT_FILES, type Mg } from '../../shared/mg';
import { sanitizeMg } from '../../shared/mgSanitize';
import { MG_TEMPLATES } from '../../shared/mgTemplates';

export interface DesignedGraphic {
  mg: Mg;
  duration: number;
  name: string;
  explanation: string;
}

export async function designGraphic(description: string, opts: { base?: { mg: Mg; duration: number } | null; w?: number; h?: number } = {}): Promise<DesignedGraphic> {
  const w = opts.w ?? 1920;
  const h = opts.h ?? 1080;
  const examples = MG_TEMPLATES.filter((t) => ['lower-third', 'kill-counter', 'callout', 'clutch', 'achievement'].includes(t.id))
    .map((t) => `- ${t.name} (${t.duration} s, ${t.hint}): ${JSON.stringify({ params: t.mg.params, layers: t.mg.layers })}`)
    .join('\n');
  const prompt = readResource('prompts/graphic-designer.md')
    .replace('{{DESCRIPTION}}', description.replace(/"/g, '“'))
    .replace(
      '{{BASE}}',
      opts.base ? `\nChange this existing graphic (keep everything the request doesn't mention, including its settings' values):\n${JSON.stringify({ duration: opts.base.duration, params: opts.base.mg.params, layers: opts.base.mg.layers })}\n` : '',
    )
    .replace('{{W}}', String(w))
    .replace('{{H}}', String(h))
    .replace('{{SHAPE}}', w > h * 1.2 ? 'landscape 16:9' : h > w * 1.2 ? 'portrait 9:16' : 'square')
    .replace('{{FONTS}}', Object.keys(MG_FONT_FILES).join(', '))
    .replace('{{ANIMS}}', MG_ANIMS.join(', '))
    .replace('{{EASES}}', MG_EASES.join(', '))
    .replace('{{EXAMPLES}}', examples);
  const r = await claudeJson<{ name: string; explanation: string; duration: number; params: Record<string, string>; layers: unknown[] }>({
    task: 'graphic-designer',
    tier: 'smart',
    timeoutMs: 4 * 60_000,
    system: 'You are a motion designer inside a video editing app. You answer only with the structured graphic.',
    prompt,
    schema: JSON.parse(readResource('schemas/graphic.json')),
    validate: (x) => {
      try {
        const mg = sanitizeMg(x);
        return mg.layers.length ? null : 'The graphic has no layers (only text, rect, ellipse and poly layers are kept).';
      } catch (e) {
        return `Invalid graphic: ${(e as Error).message.slice(0, 300)}`;
      }
    },
  });
  const name = (r.name || 'Graphic').slice(0, 40);
  return { mg: { ...sanitizeMg(r), name }, duration: Math.max(0.5, Math.min(60, r.duration || 4)), name, explanation: r.explanation ?? '' };
}

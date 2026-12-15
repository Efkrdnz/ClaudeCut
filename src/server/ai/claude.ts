/**
 * Claude access.
 *
 * Default: the user's installed Claude Code CLI in headless mode (`claude -p`), which runs on
 * their own Claude subscription login. Structured output comes back in `structured_output`,
 * already validated against the JSON schema we pass with --json-schema.
 *
 * If ANTHROPIC_API_KEY is set, the Messages API is used instead (forced tool call for JSON).
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { config } from '../config';
import { recordUsage } from './usage';

export type ClaudeTier = 'fast' | 'smart';

export interface ClaudeJsonRequest {
  task: string; // for the usage log
  /**
   * The task's fixed instructions (and anything else that stays the same between calls, e.g. a plan's
   * sources). Sent as the system prompt, which is cached: repeat calls within a few minutes pay ~10 % for it.
   */
  system: string;
  /** What changes per call: the current state, the user's words. */
  prompt: string;
  schema: object;
  tier?: ClaudeTier;
  timeoutMs?: number;
  /** Extra checks beyond the schema. Return an error message to trigger the one retry. */
  validate?: (r: any) => string | null;
}

const workDir = path.join(config.dataDir, 'claude-work');
fs.mkdirSync(workDir, { recursive: true });

let resolved: { cmd: string; pre: string[] } | null | undefined;

const SYSTEM_PREAMBLE = 'You are a component inside a video-production app. Follow the instructions exactly and answer only through the structured output.';

/** The system prompt as a file (one per distinct text; the command line can't hold long prompts on Windows). */
function systemFile(system: string): string {
  const text = `${SYSTEM_PREAMBLE}\n\n${system}`;
  const file = path.join(workDir, `system-${createHash('sha1').update(text).digest('hex').slice(0, 16)}.md`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, text);
    // keep the folder small: drop prompt files nobody has used for a day
    const old = Date.now() - 86_400_000;
    for (const f of fs.readdirSync(workDir)) {
      if (!f.startsWith('system-')) continue;
      const fp = path.join(workDir, f);
      try {
        if (fs.statSync(fp).atimeMs < old && fs.statSync(fp).mtimeMs < old) fs.rmSync(fp, { force: true });
      } catch {
        /* in use */
      }
    }
  }
  return file;
}

/** Find the claude executable. On Windows, avoid .cmd shims (they need a shell and break quoting). */
export function resolveClaudeCli(): { cmd: string; pre: string[] } | null {
  if (resolved !== undefined) return resolved;
  resolved = null;
  const p = config.claude.cliPath;
  try {
    if (process.platform === 'win32') {
      let hits: string[] = [];
      if (path.isAbsolute(p)) hits = [p];
      else {
        try {
          hits = execFileSync('where', [p], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(Boolean);
        } catch {
          hits = [];
        }
        // Default install places, for when the app started before PATH was updated
        const home = process.env.USERPROFILE ?? '';
        const appdata = process.env.APPDATA ?? '';
        const local = process.env.LOCALAPPDATA ?? '';
        for (const c of [
          path.join(home, '.local', 'bin', 'claude.exe'),
          path.join(local, 'Programs', 'claude', 'claude.exe'),
          path.join(local, 'AnthropicClaude', 'claude.exe'),
          path.join(appdata, 'npm', 'claude.cmd'),
        ])
          if (c && fs.existsSync(c)) hits.push(c);
      }
      const exe = hits.find((h) => h.toLowerCase().endsWith('.exe'));
      if (exe) resolved = { cmd: exe, pre: [] };
      else {
        const cmd = hits.find((h) => h.toLowerCase().endsWith('.cmd'));
        if (cmd) {
          const cli = path.join(path.dirname(cmd), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
          // Node itself may not be installed: Electron can run the script as Node.
          if (fs.existsSync(cli)) resolved = { cmd: process.versions.electron ? process.execPath : 'node', pre: [cli] };
        }
      }
    } else {
      execFileSync(p, ['--version'], { stdio: 'ignore', timeout: 15000 });
      resolved = { cmd: p, pre: [] };
    }
  } catch {
    resolved = null;
  }
  return resolved;
}

/** Forget the found CLI (after installing Claude Code). */
export const recheckClaude = () => {
  resolved = undefined;
};

export function claudeStatus(): { available: boolean; via: 'cli' | 'api' | 'none'; detail: string } {
  if (config.claude.apiKey) return { available: true, via: 'api', detail: 'ANTHROPIC_API_KEY' };
  const cli = resolveClaudeCli();
  if (cli) return { available: true, via: 'cli', detail: [cli.cmd, ...cli.pre].join(' ') };
  return { available: false, via: 'none', detail: 'Install Claude Code and run `claude` once to log in' };
}

/** The answer came back but was wrong (schema, validation): worth one retry. Timeouts, auth, a missing CLI are not. */
class BadAnswer extends Error {}

export async function claudeJson<T>(req: ClaudeJsonRequest): Promise<T> {
  const checked = async (r: ClaudeJsonRequest) => {
    const out = await runOnce<T>(r);
    const problem = req.validate?.(out);
    if (problem) throw new BadAnswer(problem);
    return out;
  };
  try {
    return await checked(req);
  } catch (e) {
    if (!(e instanceof BadAnswer)) throw e;
    // the system prompt is unchanged, so the retry reads it from the cache
    return await checked({
      ...req,
      prompt: `${req.prompt}\n\n(Your previous answer was rejected: ${e.message}. Fix that and answer again.)`,
    });
  }
}

/** Fill {{NAME}} placeholders (values inserted as-is, never read as replacement patterns). */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/**
 * A prompt file split for caching: the part before `<!-- context` is the fixed instructions (system prompt),
 * the part after is the per-call context. Files without the marker go whole into the message (one-off
 * calls gain nothing from caching, and writing the cache costs a little extra).
 */
export function promptParts(template: string, vars: Record<string, string | number>): { system: string; prompt: string } {
  const i = template.indexOf('<!-- context');
  if (i < 0) return { system: '', prompt: fill(template, vars).trim() };
  const rest = template.slice(i);
  return { system: fill(template.slice(0, i), vars).trim(), prompt: fill(rest.slice(rest.indexOf('-->') + 3), vars).trim() };
}

async function runOnce<T>(req: ClaudeJsonRequest): Promise<T> {
  return config.claude.apiKey ? viaApi<T>(req) : viaCli<T>(req);
}

function viaCli<T>(req: ClaudeJsonRequest): Promise<T> {
  const cli = resolveClaudeCli();
  if (!cli) throw new Error('Claude Code CLI not found. Install it and log in with your subscription.');
  const model = req.tier === 'smart' ? config.claude.smart : config.claude.fast;
  const args = [
    ...cli.pre,
    '-p',
    '--output-format', 'json',
    '--model', model,
    '--tools', '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--system-prompt-file', systemFile(req.system),
    '--json-schema', JSON.stringify(req.schema),
    // quick jobs (captions, labels) don't need long thinking
    ...(req.tier === 'smart' ? [] : ['--effort', 'low']),
  ];
  return new Promise((resolve, reject) => {
    const env = cli.cmd === process.execPath ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
    const child = spawn(cli.cmd, args, { cwd: workDir, windowsHide: true, env });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude timed out after ${(req.timeoutMs ?? 240000) / 1000}s`));
    }, req.timeoutMs ?? 240000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        const u = j.usage ?? {};
        recordUsage({
          provider: 'claude',
          model: Object.keys(j.modelUsage ?? {})[0] ?? model,
          task: req.task,
          input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          cached: u.cache_read_input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cost: j.total_cost_usd ?? 0,
        });
        if (j.is_error) return reject(new Error(j.result || 'claude returned an error'));
        if (j.structured_output) return resolve(j.structured_output as T);
        try {
          return resolve(JSON.parse(j.result) as T);
        } catch {
          return reject(new BadAnswer('Answer only with the structured output.'));
        }
      } catch {
        reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 500)}`));
      }
    });
    child.stdin.end(req.prompt || 'Answer now.');
  });
}

async function viaApi<T>(req: ClaudeJsonRequest): Promise<T> {
  const model = req.tier === 'smart' ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': config.claude.apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 16000,
      system: [{ type: 'text', text: `${SYSTEM_PREAMBLE}\n\n${req.system}`, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.prompt || 'Answer now.' }],
      tools: [{ name: 'answer', description: 'Return the answer', input_schema: req.schema }],
      tool_choice: { type: 'tool', name: 'answer' },
    }),
  });
  const j: any = await res.json();
  if (!res.ok) throw new Error(j?.error?.message ?? `Anthropic API ${res.status}`);
  if (j.stop_reason === 'max_tokens') throw new BadAnswer('The answer was cut off: keep it shorter.');
  const u = j.usage ?? {};
  recordUsage({ provider: 'claude', model, task: req.task, input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 });
  const block = j.content?.find((c: any) => c.type === 'tool_use');
  if (!block) throw new BadAnswer('Answer with the tool.');
  return block.input as T;
}

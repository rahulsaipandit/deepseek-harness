import { EventEmitter } from 'node:events'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Capability, Manifest } from '../src/manifest.ts'
import type { SpawnFn } from '../src/runner.ts'

export function cap(overrides: Partial<Capability> & { id: string }): Capability {
  return {
    kind: 'cli',
    summary: `summary of ${overrides.id}`,
    tool_name: overrides.id.replace(/\./g, '_'),
    params: [],
    classified: true,
    long_running: false,
    outward_facing: false,
    paid_or_off_machine: false,
    needs_approval: false,
    ...overrides,
  }
}

export const manifest: Manifest = {
  python: '.venv/Scripts/python.exe',
  capabilities: [
    cap({ id: 'cli.create', params: [{ name: 'project_id', positional: true, required: true, schema: { type: 'string' } }] }),
    cap({ id: 'cli.voiceover', needs_approval: true, paid_or_off_machine: true }),
    cap({ id: 'cli.publish', needs_approval: true, outward_facing: true }),
    cap({ id: 'cli.render', long_running: true }),
    cap({ id: 'script.unreviewed', classified: false }),
  ],
}

export interface SpawnCall { command: string; args: string[]; cwd: string | undefined; env: NodeJS.ProcessEnv | undefined }

/** A fake `child_process.spawn`: records calls, replies with `stdout` and `code` on the next tick. */
export function fakeSpawn(reply: { stdout?: string; stderr?: string; code?: number } = {}): { spawn: SpawnFn; calls: SpawnCall[]; killed: number[] } {
  const calls: SpawnCall[] = []
  const killed: number[] = []
  const spawn = ((command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
    if (command === 'taskkill') { killed.push(Number(args[1])); return new EventEmitter() }
    calls.push({ command, args, cwd: options.cwd, env: options.env })
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 4242, kill: () => { killed.push(4242) } })
    queueMicrotask(() => {
      if (reply.stdout !== undefined) child.stdout.emit('data', Buffer.from(reply.stdout))
      if (reply.stderr !== undefined) child.stderr.emit('data', Buffer.from(reply.stderr))
      if (reply.code !== undefined) child.emit('close', reply.code)
    })
    return child
  }) as unknown as SpawnFn
  return { spawn, calls, killed }
}

export function execution(overrides: { agent?: unknown; signal?: AbortSignal } = {}): ToolRunContext {
  return {
    name: 've_run',
    callId: 'call-1',
    agent: 'agent' in overrides ? overrides.agent : { session: { id: 'session-1' } },
    signal: overrides.signal ?? new AbortController().signal,
    deferContext: () => undefined,
    concludeTurn: () => undefined,
  } as unknown as ToolRunContext
}

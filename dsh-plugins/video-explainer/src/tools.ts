/**
 * The model-facing tools. They hold no pipeline logic: each call is validated against the manifest, gated by
 * human approval where the manifest says so, and run through video_explainer's runner. The model can never set
 * `--approved`: no tool schema has such a field, and a call that tries to pass one is refused.
 * @module
 */

import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import { requestApproval, type ApprovalLike } from './approval.ts'
import { approvalReasons, findCapability, type Capability, type Manifest } from './manifest.ts'
import { startRunner, type RunnerConfig, type SpawnFn } from './runner.ts'

/** Job kind used for long-running capabilities. */
export const JOB_KIND = 'videoexplainer'

/** The part of a job handle the adapter writes to. */
export interface JobWriter {
  append(text: string, options?: { channel?: 'stdout' | 'stderr' | 'log' }): void
  updateProgress(line: string): void
}

/** The part of `ctx.jobs` this adapter uses. */
export interface JobsLike {
  start(spec: {
    kind: string
    label: string
    owner: string
    run(job: JobWriter): {
      cancel(reason?: string): void
      done: Promise<{ status: 'completed' | 'killed' | 'failed'; detail?: string; exitCode?: number }>
    }
  }): string
}

/** Everything the tools need from outside. Services are read lazily so a late-mounting service still works. */
export interface ToolDeps {
  readonly manifest: Manifest
  readonly syncRunner: RunnerConfig
  readonly jobRunner: RunnerConfig
  readonly spawn: SpawnFn
  readonly approval: () => ApprovalLike | undefined
  readonly jobs: () => JobsLike | undefined
  readonly registration: 'meta' | 'per-capability'
  readonly include: readonly string[]
  readonly exclude: readonly string[]
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

const LIST_LIMIT = 200
const RENDER_LIMIT = 8000

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Summary row used by `ve_list`. */
function row(cap: Capability): Json {
  return {
    id: cap.id,
    tool_name: cap.tool_name,
    kind: cap.kind,
    summary: cap.summary,
    long_running: cap.long_running,
    needs_human_approval: approvalReasons(cap).length > 0,
  }
}

/**
 * Run one capability: refuse a self-approval attempt, ask a human when required, then run or start a job.
 * @param deps - services and limits.
 * @param cap - the capability.
 * @param params - the parameters the model supplied.
 * @param exec - the tool execution.
 * @returns the runner's JSON result, or a started-job receipt.
 * @throws Error when the call is refused or cannot be started.
 */
export async function runCapability(deps: ToolDeps, cap: Capability, params: Record<string, unknown>, exec: ToolExecution): Promise<Json> {
  if ('approved' in params) throw new Error('video-explainer: "approved" is not a parameter; approval comes from a human, never from the call')
  // Checked before asking a human, so an approval is never spent on a call that cannot start.
  const jobs = cap.long_running ? deps.jobs() : undefined
  const owner = exec.agent?.session.id
  if (cap.long_running && (jobs === undefined || owner === undefined)) {
    throw new Error(`video-explainer: ${cap.id} is long-running and needs a job registry and an owning session`)
  }
  const reasons = approvalReasons(cap)
  let approved = false
  if (reasons.length > 0) {
    const outcome = await requestApproval(deps.approval(), exec, cap, params, reasons)
    if (outcome !== 'allowed-once') throw new Error(`video-explainer: ${cap.id} was not run: approval ${outcome}`)
    approved = true
  }
  if (jobs !== undefined && owner !== undefined) {
    const jobId = jobs.start({
      kind: JOB_KIND,
      label: `video_explainer ${cap.id}`,
      owner,
      run(job) {
        const handle = startRunner(deps.spawn, deps.jobRunner, cap.id, params, approved)
        const done = handle.done.then((res) => {
          if (res.stdout !== '') job.append(res.stdout, { channel: 'stdout' })
          if (res.stderr !== '') job.append(res.stderr, { channel: 'stderr' })
          if (res.spawnError !== undefined) return { status: 'failed' as const, detail: res.spawnError }
          if (res.cancelled) return { status: 'killed' as const, detail: res.timedOut ? 'timeout' : 'cancelled' }
          return { status: 'completed' as const, ...res.exitCode !== null ? { exitCode: res.exitCode } : {} }
        })
        return { cancel: handle.cancel, done }
      },
    })
    return { ok: true, started: true, job_id: jobId, capability: cap.id }
  }
  const res = await startRunner(deps.spawn, deps.syncRunner, cap.id, params, approved, exec.signal).done
  if (isPlainObject(res.json)) return res.json as Json
  return {
    ok: false,
    capability: cap.id,
    exit_code: res.exitCode,
    timed_out: res.timedOut,
    cancelled: res.cancelled,
    ...res.spawnError !== undefined ? { spawn_error: res.spawnError } : {},
    stdout_tail: res.stdout.slice(-2000),
    stderr_tail: res.stderr.slice(-2000),
  }
}

function output(): ToolDefinition['output'] {
  return {
    schema: { type: 'object' },
    render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value, null, 2).slice(0, RENDER_LIMIT) }],
  }
}

function lookup(deps: ToolDeps, ref: unknown): Capability {
  if (typeof ref !== 'string' || ref === '') throw new Error('video-explainer: "id" must be a capability id or tool name')
  const cap = findCapability(deps.manifest, ref)
  if (cap === undefined) throw new Error(`video-explainer: unknown capability "${ref}"; call ve_list`)
  return cap
}

function selected(deps: ToolDeps): Capability[] {
  const match = (list: readonly string[], cap: Capability): boolean => list.includes(cap.id) || list.includes(cap.tool_name)
  return deps.manifest.capabilities.filter(cap => (deps.include.length === 0 || match(deps.include, cap)) && !match(deps.exclude, cap))
}

function paramsSchema(cap: Capability): Record<string, unknown> {
  return {
    type: 'object',
    properties: Object.fromEntries(cap.params.map(param => [param.name, param.schema])),
    required: cap.params.filter(param => param.required).map(param => param.name),
    additionalProperties: false,
  }
}

/**
 * Build the tool definitions for the configured registration mode.
 * @param deps - services, manifest and limits.
 * @returns definitions ready for `ctx.tools.register`.
 */
export function createTools(deps: ToolDeps): ToolDefinition[] {
  for (const ref of [...deps.include, ...deps.exclude]) {
    if (findCapability(deps.manifest, ref) === undefined) throw new Error(`video-explainer: include/exclude names no capability in the manifest: "${ref}"`)
  }
  // No tool-level deadline: it would also count the time a human takes to answer the approval. The runner enforces its own timeout.
  if (deps.registration === 'per-capability') {
    return selected(deps).map(cap => ({
      name: `ve_${cap.tool_name}`,
      description: `${cap.summary} (video_explainer capability ${cap.id})`,
      parameters: paramsSchema(cap),
      output: output(),
      isConcurrencySafe: () => false,
      execute: async (args: unknown, exec: ToolExecution) => runCapability(deps, cap, isPlainObject(args) ? args : {}, exec),
    }) as ToolDefinition)
  }
  const list: ToolDefinition = {
    name: 've_list',
    description: 'List video_explainer capabilities (id, summary, whether a human must approve it). Read only. Optional filters: kind, query, long_running.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'Only this kind (for example cli or script).' },
        query: { type: 'string', description: 'Only capabilities whose id or summary contains this text.' },
        long_running: { type: 'boolean', description: 'Only long-running (true) or short (false) capabilities.' },
      },
      additionalProperties: false,
    },
    output: output(),
    isConcurrencySafe: () => true,
    execute: async (args: unknown) => {
      const a = isPlainObject(args) ? args : {}
      const query = typeof a['query'] === 'string' ? a['query'].toLowerCase() : undefined
      const rows = selected(deps).filter(cap =>
        (typeof a['kind'] !== 'string' || cap.kind === a['kind'])
        && (typeof a['long_running'] !== 'boolean' || cap.long_running === a['long_running'])
        && (query === undefined || `${cap.id} ${cap.summary}`.toLowerCase().includes(query)))
      return { total: rows.length, shown: Math.min(rows.length, LIST_LIMIT), capabilities: rows.slice(0, LIST_LIMIT).map(row) } as Json
    },
  } as ToolDefinition
  const describe: ToolDefinition = {
    name: 've_describe',
    description: 'Describe one video_explainer capability: parameters and what approval it needs. Read only.',
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'Capability id (cli.create) or tool name (cli_create).' } }, required: ['id'], additionalProperties: false },
    output: output(),
    isConcurrencySafe: () => true,
    execute: async (args: unknown) => {
      const cap = lookup(deps, isPlainObject(args) ? args['id'] : undefined)
      if (selected(deps).every(candidate => candidate.id !== cap.id)) throw new Error(`video-explainer: ${cap.id} is not enabled in this profile`)
      return { ...row(cap) as Record<string, Json>, approval_reasons: approvalReasons(cap), parameters: paramsSchema(cap) as Json }
    },
  } as ToolDefinition
  const run: ToolDefinition = {
    name: 've_run',
    description: 'Run one video_explainer capability by id with a params object. Capabilities that spend money, send data off the machine or publish ask a human first and are refused without a yes. Long-running ones start as background jobs; use job_output to read them.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Capability id (cli.create) or tool name (cli_create). See ve_list.' },
        params: { type: 'object', description: 'Parameters as listed by ve_describe.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: output(),
    isConcurrencySafe: () => false,
    execute: async (args: unknown, exec: ToolExecution) => {
      const a = isPlainObject(args) ? args : {}
      if ('approved' in a) throw new Error('video-explainer: "approved" is not accepted; approval comes from a human, never from the call')
      const cap = lookup(deps, a['id'])
      const params = a['params'] === undefined ? {} : a['params']
      if (!isPlainObject(params)) throw new Error('video-explainer: "params" must be an object')
      if (selected(deps).every(candidate => candidate.id !== cap.id)) throw new Error(`video-explainer: ${cap.id} is not enabled in this profile`)
      return runCapability(deps, cap, params, exec)
    },
  } as ToolDefinition
  return [list, describe, run]
}

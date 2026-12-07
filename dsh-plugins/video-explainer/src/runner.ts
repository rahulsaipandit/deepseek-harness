/**
 * Starts video_explainer's runner as a subprocess: `python -m src.capabilities run <id> '<json>' [--approved]`.
 * `--approved` is appended only by callers that hold a human approval for this exact call.
 * @module
 */

import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

/** Injected so tests never start a process. */
export type SpawnFn = typeof nodeSpawn

/** Where and how the runner starts. */
export interface RunnerConfig {
  readonly pythonPath: string
  readonly repoRoot: string
  readonly timeoutS: number
  readonly maxOutputBytes: number
}

/** The finished process. `json` is the runner's one JSON object when stdout parses as one. */
export interface RunnerResult {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly json: unknown
  readonly cancelled: boolean
  readonly timedOut: boolean
  readonly spawnError?: string
}

/** A started run: `cancel` is idempotent; `done` never rejects. */
export interface RunnerHandle {
  readonly cancel: (reason?: string) => void
  readonly done: Promise<RunnerResult>
}

/**
 * The command line for one capability run.
 * @param cfg - interpreter and repo root.
 * @param id - capability id.
 * @param params - the validated-by-the-runner parameter object.
 * @param approved - whether a human approved this exact call.
 */
export function runnerCommand(cfg: RunnerConfig, id: string, params: Record<string, unknown>, approved: boolean): { command: string; args: string[] } {
  const args = ['-m', 'src.capabilities', 'run', id, JSON.stringify(params)]
  if (approved) args.push('--approved')
  return { command: cfg.pythonPath, args }
}

function killTree(child: ChildProcess, spawnFn: SpawnFn): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    spawnFn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // The group may already be gone; fall back to the child itself.
    child.kill('SIGTERM')
  }
}

/**
 * Start one run.
 * @param spawnFn - `child_process.spawn` or a fake.
 * @param cfg - interpreter, repo root, limits.
 * @param id - capability id.
 * @param params - parameters.
 * @param approved - human approval for this call.
 * @param signal - caller cancellation.
 */
export function startRunner(spawnFn: SpawnFn, cfg: RunnerConfig, id: string, params: Record<string, unknown>, approved: boolean, signal?: AbortSignal): RunnerHandle {
  const { command, args } = runnerCommand(cfg, id, params, approved)
  let cancelled = false
  let timedOut = false
  let child: ChildProcess
  try {
    child = spawnFn(command, args, {
      cwd: cfg.repoRoot,
      env: { ...process.env, PYTHONUTF8: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
  } catch (error) {
    const result: RunnerResult = { exitCode: null, stdout: '', stderr: '', json: undefined, cancelled: false, timedOut: false, spawnError: String(error) }
    return { cancel: () => undefined, done: Promise.resolve(result) }
  }
  let stdout = ''
  let stderr = ''
  // One decoder per stream so a multi-byte character split across chunks is not corrupted.
  const take = (decoder: StringDecoder) => (current: string, chunk: Buffer | string): string => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    return current.length >= cfg.maxOutputBytes ? current : (current + text).slice(0, cfg.maxOutputBytes)
  }
  const takeStdout = take(new StringDecoder('utf8'))
  const takeStderr = take(new StringDecoder('utf8'))
  child.stdout?.on('data', (chunk: Buffer | string) => { stdout = takeStdout(stdout, chunk) })
  child.stderr?.on('data', (chunk: Buffer | string) => { stderr = takeStderr(stderr, chunk) })
  const cancel = (_reason?: string): void => {
    if (cancelled) return
    cancelled = true
    killTree(child, spawnFn)
  }
  const timer = setTimeout(() => { timedOut = true; cancel('timeout') }, cfg.timeoutS * 1000)
  const onAbort = (): void => cancel('aborted')
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted === true) onAbort()
  const done = new Promise<RunnerResult>((resolve) => {
    const finish = (exitCode: number | null, spawnError?: string): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      let json: unknown
      try {
        json = JSON.parse(stdout)
      } catch {
        // Not a single JSON object (crash or timeout): the caller reports stdout and stderr instead.
        json = undefined
      }
      resolve({ exitCode, stdout, stderr, json, cancelled, timedOut, ...spawnError !== undefined ? { spawnError } : {} })
    }
    child.once('error', error => finish(null, String(error)))
    child.once('close', code => finish(code))
  })
  return { cancel, done }
}

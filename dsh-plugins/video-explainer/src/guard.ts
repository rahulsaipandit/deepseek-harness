/**
 * Runs video_explainer's `guard.py` for dsh tool calls. The rules stay in the script; this file only translates a
 * dsh call into the JSON the script reads and turns its answer into a denial. Anything unclear is a denial.
 * @module
 */

import type { spawnSync as nodeSpawnSync } from 'node:child_process'

/** Injected so tests never start Python. */
export type SpawnSyncFn = typeof nodeSpawnSync

/** How the guard runs and which dsh tools it watches. */
export interface GuardConfig {
  readonly pythonPath: string
  readonly repoRoot: string
  readonly guardScriptPath: string
  readonly timeoutMs: number
  /** dsh tools that can send a file or message off the machine; a video or audio path in their arguments gets the QC-receipt check. */
  readonly outwardTools: readonly string[]
}

/** The call as `guard.py` reads it on stdin. */
export interface GuardCall {
  readonly tool_name: string
  readonly tool_input: Record<string, unknown>
}

const MEDIA = /\.(mp4|mov|mkv|webm|avi|m4v|mp3|wav|m4a|aac|flac|ogg)$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function first(args: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (args[key] !== undefined) return args[key]
  return undefined
}

/** Every string value in `value` that ends like a video or audio file. */
function mediaPaths(value: unknown, found: string[] = [], depth = 0): string[] {
  if (depth > 6) return found
  if (typeof value === 'string') {
    if (MEDIA.test(value.trim())) found.push(value.trim())
  } else if (Array.isArray(value)) {
    for (const item of value) mediaPaths(item, found, depth + 1)
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) mediaPaths(item, found, depth + 1)
  }
  return found
}

// The patch parser trims leading whitespace from headers that follow an add or delete, so the guard does too.
const PATCH_FILE = /^\s*\*\*\* (Add|Update|Delete) File: (.+)$/
const PATCH_MOVE = /^\s*\*\*\* Move to: (.+)$/

/**
 * One `Write`-shaped call per file an `apply_patch` input adds or changes, carrying the lines the patch adds.
 * The format is `@deepseek-ai/dsh-fs-patch`'s: `*** Add File:`, `*** Update File:`, `*** Delete File:` and
 * `*** Move to:` headers, with `+` marking added lines. A deleted file becomes a `Write` with empty content.
 */
function patchCalls(input: string): GuardCall[] {
  const calls: GuardCall[] = []
  let current: { paths: string[]; added: string[] } | undefined
  const flush = (): void => {
    if (current !== undefined) for (const path of current.paths) calls.push({ tool_name: 'Write', tool_input: { file_path: path, content: current.added.join('\n') } })
    current = undefined
  }
  for (const line of input.split(/\r?\n/)) {
    const file = PATCH_FILE.exec(line)
    if (file !== null) {
      flush()
      // A deleted file is checked as an empty write to its path, so a path-protecting rule also covers deletion.
      current = { paths: [(file[2] as string).trim()], added: [] }
      continue
    }
    const move = PATCH_MOVE.exec(line)
    if (move !== null && current !== undefined) current.paths.push((move[1] as string).trim())
    else if (current !== undefined && line.startsWith('+')) current.added.push(line.slice(1))
  }
  flush()
  return calls
}

/**
 * Translate a dsh tool call to the calls `guard.py` reads.
 * `bash` becomes `Bash` and `pwsh` (the shell tool on Windows) becomes `PowerShell`; `write` and `edit` become `Write`
 * and `Edit`; `apply_patch` becomes one `Write` per file it touches; `present` (dsh's way of putting a file in front of
 * the user) becomes `SendUserFile`, as does a call to a configured outward tool that names a video or audio file, so
 * the script's QC-receipt rule covers those channels too. Argument names for `bash`, `write`, `edit`, `pwsh`,
 * `apply_patch` and `present` were read from a booted dsh; `str_replace_editor` is best effort.
 * @param cfg - guard configuration.
 * @param toolName - dsh tool name.
 * @param args - the call's parsed arguments.
 * @returns the calls to check; empty when no rule watches this tool.
 */
export function translateCalls(cfg: GuardConfig, toolName: string, args: unknown): GuardCall[] {
  const a = isRecord(args) ? args : {}
  if (toolName === 'pwsh' || toolName === 'powershell') return [{ tool_name: 'PowerShell', tool_input: { command: first(a, 'command') ?? '' } }]
  if (toolName === 'bash') return [{ tool_name: 'Bash', tool_input: { command: first(a, 'command') ?? '' } }]
  if (toolName === 'write') return [{ tool_name: 'Write', tool_input: { file_path: first(a, 'file_path', 'path') ?? '', content: first(a, 'content') ?? '' } }]
  if (toolName === 'edit' || toolName === 'str_replace_editor') {
    return [{
      tool_name: 'Edit',
      tool_input: { file_path: first(a, 'file_path', 'path') ?? '', new_string: first(a, 'new_string', 'new_str', 'file_text', 'content') ?? '' },
    }]
  }
  if (toolName === 'apply_patch') return typeof a['input'] === 'string' ? patchCalls(a['input']) : []
  if (toolName === 'present') {
    // dsh's `present` takes `files: [{ path, description? }]`; bare strings are accepted too.
    const files = Array.isArray(a['files'])
      ? a['files'].flatMap((f: unknown): string[] => {
        if (typeof f === 'string') return [f]
        return isRecord(f) && typeof f['path'] === 'string' ? [f['path']] : []
      })
      : []
    return files.length === 0 ? [] : [{ tool_name: 'SendUserFile', tool_input: { files } }]
  }
  if (cfg.outwardTools.includes(toolName)) {
    const files = mediaPaths(a)
    return files.length === 0 ? [] : [{ tool_name: 'SendUserFile', tool_input: { files } }]
  }
  return []
}

/**
 * Run the guard on one call.
 * Allowed only when the script exits 0 with no output, or prints a decision other than deny and `allow` is explicit.
 * A missing interpreter, a timeout, a nonzero exit, unparseable output or an unknown decision is a denial.
 * @param cfg - guard configuration.
 * @param spawnSyncFn - `child_process.spawnSync` or a fake.
 * @param call - the translated call.
 * @returns a denial reason, or `undefined` to allow.
 */
export function runGuard(cfg: GuardConfig, spawnSyncFn: SpawnSyncFn, call: GuardCall): string | undefined {
  const result = spawnSyncFn(cfg.pythonPath, [cfg.guardScriptPath], {
    cwd: cfg.repoRoot,
    input: JSON.stringify(call),
    encoding: 'utf8',
    timeout: cfg.timeoutMs,
    windowsHide: true,
    // VE_GUARD_STRICT_APPROVAL turns on guard.py rule 5: a shell command cannot run an approval-gated capability.
    env: { ...process.env, PYTHONUTF8: '1', VE_GUARD_STRICT_APPROVAL: '1' },
  })
  if (result.error !== undefined) return `video_explainer guard could not run (${String(result.error)}); the call is refused`
  if (result.status !== 0) return `video_explainer guard failed with exit ${String(result.status)}; the call is refused`
  const out = String(result.stdout ?? '').trim()
  if (out === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(out)
  } catch {
    return 'video_explainer guard printed output that is not JSON; the call is refused'
  }
  const decision = isRecord(parsed) && isRecord(parsed['hookSpecificOutput']) ? parsed['hookSpecificOutput'] : undefined
  if (decision?.['permissionDecision'] === 'allow') return undefined
  if (decision?.['permissionDecision'] === 'deny') {
    const reason = decision['permissionDecisionReason']
    return typeof reason === 'string' && reason !== '' ? reason : 'video_explainer guard denied the call'
  }
  return 'video_explainer guard printed an unknown decision; the call is refused'
}

/**
 * The full check for one dsh call: every translated call must pass.
 * @param cfg - guard configuration.
 * @param spawnSyncFn - `child_process.spawnSync` or a fake.
 * @param toolName - dsh tool name.
 * @param args - parsed arguments.
 * @returns a denial reason, or `undefined` to allow.
 */
export function checkCall(cfg: GuardConfig, spawnSyncFn: SpawnSyncFn, toolName: string, args: unknown): string | undefined {
  for (const call of translateCalls(cfg, toolName, args)) {
    const denial = runGuard(cfg, spawnSyncFn, call)
    if (denial !== undefined) return denial
  }
  return undefined
}

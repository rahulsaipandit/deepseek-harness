/**
 * Configuration shared by the adapter and guard plugins. Paths are never hard-coded: `repoRoot` is required and
 * everything else resolves from it, or from the manifest's own `contract.python`, in one explicit step.
 * @module
 */

import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import type { Manifest } from './manifest.ts'

export const Config = z.object({
  /** Absolute path of the video_explainer checkout. Required. */
  repoRoot: z.string(),
  /** Manifest path. Empty means `<repoRoot>/capabilities.json`. */
  manifestPath: z.string().default(''),
  /** Python interpreter. Empty means the manifest's `contract.python` under `repoRoot`. */
  pythonPath: z.string().default(''),
  /** `meta`: three tools (`ve_list`, `ve_describe`, `ve_run`). `per-capability`: one tool per capability. */
  registration: z.union([z.const('meta'), z.const('per-capability')]).default('meta'),
  /** Capability ids or tool names to offer; empty means all. */
  include: z.array(z.string()).default([]),
  /** Capability ids or tool names never to offer. */
  exclude: z.array(z.string()).default([]),
  /** Seconds a short capability may run. */
  runnerTimeoutS: z.number().default(300),
  /** Seconds a long-running capability's job may run. */
  jobTimeoutS: z.number().default(7200),
  /** Byte cap on collected runner output per stream. */
  maxOutputBytes: z.number().default(1_048_576),
  /** Offer `<repoRoot>/.claude/skills` to dsh under hyphenated aliases. Empty `skillsDir` means that folder. */
  skills: z.boolean().default(true),
  skillsDir: z.string().default(''),
  /** Guard script. Empty means `<repoRoot>/.claude/hooks/guard.py`. */
  guardScriptPath: z.string().default(''),
  /** Milliseconds the guard script may run per call. */
  guardTimeoutMs: z.number().default(10_000),
  /** dsh tools that can send a file or message off the machine; media paths in their arguments get the QC-receipt check. */
  outwardTools: z.array(z.string()).default([]),
})

export type Config = Schemastery.TypeT<typeof Config>

/** Every path and limit, resolved and checked. */
export interface Resolved {
  readonly repoRoot: string
  readonly manifestPath: string
  readonly pythonPath: string
  readonly skillsDir: string
  readonly guardScriptPath: string
}

/** True when the text contains a forward slash or a backslash. */
function hasSeparator(value: string): boolean {
  return value.includes('/') || value.includes(String.fromCharCode(92))
}

/** Longest delay `setTimeout` accepts is 2^31-1 ms; larger values fire at once. */
const MAX_SECONDS = 2_147_483

function positive(field: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`video-explainer: ${field} must be a positive number`)
}

function seconds(field: string, value: number): void {
  positive(field, value)
  if (value > MAX_SECONDS) throw new Error(`video-explainer: ${field} must be at most ${MAX_SECONDS} seconds`)
}

/**
 * Resolve paths and validate limits. Fails loudly at load rather than later at the first call.
 * @param config - raw config.
 * @param manifest - the parsed manifest, for `contract.python`; pass `undefined` to resolve only the manifest path.
 * @param exists - injected for tests.
 */
export function resolveConfig(config: Config, manifest: Manifest | undefined, exists: (path: string) => boolean = existsSync): Resolved {
  if (!isAbsolute(config.repoRoot)) throw new Error('video-explainer: repoRoot must be an absolute path')
  seconds('runnerTimeoutS', config.runnerTimeoutS)
  seconds('jobTimeoutS', config.jobTimeoutS)
  positive('maxOutputBytes', config.maxOutputBytes)
  positive('guardTimeoutMs', config.guardTimeoutMs)
  const pick = (value: string, fallback: string): string => (value === '' ? fallback : resolve(config.repoRoot, value))
  // A bare command such as `python` is looked up on PATH by the OS, so it is kept as written.
  const bare = (value: string): boolean => value !== '' && !hasSeparator(value)
  const resolved: Resolved = {
    repoRoot: config.repoRoot,
    manifestPath: pick(config.manifestPath, join(config.repoRoot, 'capabilities.json')),
    pythonPath: bare(config.pythonPath) ? config.pythonPath : pick(config.pythonPath, manifest?.python === undefined ? '' : resolve(config.repoRoot, manifest.python)),
    skillsDir: pick(config.skillsDir, join(config.repoRoot, '.claude', 'skills')),
    guardScriptPath: pick(config.guardScriptPath, join(config.repoRoot, '.claude', 'hooks', 'guard.py')),
  }
  if (!exists(resolved.repoRoot)) throw new Error(`video-explainer: repoRoot does not exist: ${resolved.repoRoot}`)
  if (!exists(resolved.manifestPath)) throw new Error(`video-explainer: manifest not found: ${resolved.manifestPath}`)
  return resolved
}

/**
 * Check the interpreter after the manifest is known.
 * @param resolved - resolved paths.
 * @param exists - injected for tests.
 */
export function assertPython(resolved: Resolved, exists: (path: string) => boolean = existsSync): void {
  if (resolved.pythonPath === '') throw new Error('video-explainer: set pythonPath; the manifest has no contract.python')
  // A bare command name cannot be checked without searching PATH; a wrong one fails at the first run with a spawn error.
  if (!hasSeparator(resolved.pythonPath)) return
  if (!exists(resolved.pythonPath)) throw new Error(`video-explainer: Python interpreter not found: ${resolved.pythonPath}`)
}

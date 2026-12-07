/**
 * `dsh-plugin-video-explainer/guard`: denies tool calls that video_explainer's `guard.py` denies. Registered as a
 * monotonic guard, so no later listener can turn a denial back into permission. The script runs synchronously for
 * the few tools it watches (`bash`, `write`, `edit` and the configured outward tools); that blocks for one Python
 * start per matched call.
 * @module
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { assertPython, Config, resolveConfig } from './config.ts'
import { checkCall, type GuardConfig } from './guard.ts'
import { loadManifest } from './manifest.ts'

export const name = 'video-explainer-guard'
export const inject = ['tools']
export { Config }

/**
 * Register the guard.
 * @param ctx - the plugin context.
 * @param config - validated configuration (the same fields as the adapter).
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const early = resolveConfig(config, undefined)
  const resolved = resolveConfig(config, await loadManifest(early.manifestPath))
  assertPython(resolved)
  if (!existsSync(resolved.guardScriptPath)) throw new Error(`video-explainer: guard script not found: ${resolved.guardScriptPath}`)
  const guard: GuardConfig = {
    pythonPath: resolved.pythonPath,
    repoRoot: resolved.repoRoot,
    guardScriptPath: resolved.guardScriptPath,
    timeoutMs: config.guardTimeoutMs,
    outwardTools: config.outwardTools,
  }
  ctx.tools.guard(execution => checkCall(guard, spawnSync, execution.name, execution.arguments))
}

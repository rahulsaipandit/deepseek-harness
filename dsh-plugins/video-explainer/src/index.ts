/**
 * `dsh-plugin-video-explainer`: a thin, replaceable adapter. It reads video_explainer's `capabilities.json`, offers
 * the capabilities as tools, asks a human before any that spend money or publish, runs long ones as background
 * jobs, and offers `.claude/skills` to dsh. It holds no pipeline logic; a different harness replaces it by reading
 * the same manifest.
 * @module dsh-plugin-video-explainer
 */

import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { assertPython, Config, resolveConfig } from './config.ts'
import { loadManifest } from './manifest.ts'
import { createSkillProvider, scanSkills, type VeSkillProvider } from './skills.ts'
import { createTools, type JobsLike } from './tools.ts'
import type { ApprovalLike } from './approval.ts'

export const name = 'video-explainer'
export const inject = ['tools', 'approval', 'jobs', 'skills']
export { Config }

interface SkillsLike {
  registerProvider(create: (control: unknown) => VeSkillProvider): () => void
}

/**
 * Read a service another plugin provides. The caller's `inject` list is what makes it resolvable at runtime; the
 * services are typed here by the few methods this adapter calls, so it needs no version of their packages.
 */
function service<T>(ctx: Context, key: string): T | undefined {
  return (ctx as unknown as Record<string, T | undefined>)[key]
}

/**
 * Register the tools and the skill provider.
 * @param ctx - the plugin context.
 * @param config - validated configuration.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const early = resolveConfig(config, undefined)
  const manifest = await loadManifest(early.manifestPath)
  const resolved = resolveConfig(config, manifest)
  assertPython(resolved)
  const runner = { pythonPath: resolved.pythonPath, repoRoot: resolved.repoRoot, maxOutputBytes: config.maxOutputBytes }
  const tools = createTools({
    manifest,
    syncRunner: { ...runner, timeoutS: config.runnerTimeoutS },
    jobRunner: { ...runner, timeoutS: config.jobTimeoutS },
    spawn,
    approval: () => service<ApprovalLike>(ctx, 'approval'),
    jobs: () => service<JobsLike>(ctx, 'jobs'),
    registration: config.registration,
    include: config.include,
    exclude: config.exclude,
  })
  for (const tool of tools) ctx.tools.register(tool)
  if (!config.skills) return
  if (!(await stat(resolved.skillsDir).catch(() => undefined))?.isDirectory()) {
    throw new Error(`video-explainer: skillsDir is not a directory: ${resolved.skillsDir}`)
  }
  const { skills, skipped } = await scanSkills(resolved.skillsDir)
  for (const item of skipped) ctx.logger.warn(`video-explainer: skill folder ${item.folder} not offered: ${item.reason}`)
  ctx.logger.info(`video-explainer: ${manifest.capabilities.length} capabilities, ${skills.length} skills offered`)
  const skillRegistry = service<SkillsLike>(ctx, 'skills')
  if (skillRegistry === undefined) throw new Error('video-explainer: no ctx.skills service; set skills: false or mount a skill provider')
  skillRegistry.registerProvider(() => createSkillProvider(resolved.skillsDir))
}

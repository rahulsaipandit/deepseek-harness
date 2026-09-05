/**
 * Runs one reporting-stage script from an adopted legal skill (`prepass.py`, `synthesize.py`) as a
 * managed subprocess scoped to the session workspace, and returns its JSON stdout as a typed
 * value instead of leaving the model to run it through the raw `bash` tool and re-explain the
 * output in prose.
 *
 * @module @deepseek-ai/dsh-legal-skills-tools/run-stage
 */

import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SubprocessCollect } from '@deepseek-ai/dsh-subprocess'
import type { LegalSkillName } from './types.ts'

export type LegalStageName = 'prepass' | 'synthesize'

export interface RunStageArgs {
  skill: LegalSkillName
  skillRoot: string
  stage: LegalStageName
  argv: readonly string[]
  cwd: string
  signal: AbortSignal | undefined
}

export interface LegalStageResult {
  skill: LegalSkillName
  stage: LegalStageName
  exitCode: number | null
  json: JsonValue | undefined
  stdout: string
  stderr: string
}

const SCRIPT_BY_STAGE: Record<LegalStageName, string> = {
  prepass: 'scripts/prepass.py',
  synthesize: 'scripts/synthesize.py',
}

const MAX_OUTPUT_BYTES = 4_000_000

function collect(): SubprocessCollect {
  return { maxBytes: MAX_OUTPUT_BYTES }
}

function parseJsonOutput(stdout: string): JsonValue | undefined {
  const trimmed = stdout.trim()
  if (trimmed.length === 0) return undefined
  try {
    return JSON.parse(trimmed) as JsonValue
  } catch {
    const lastLine = trimmed.split(/\r?\n/).at(-1) ?? ''
    try {
      return JSON.parse(lastLine) as JsonValue
    } catch {
      return undefined
    }
  }
}

/**
 * Spawns `python3 <skillRoot>/scripts/<stage>.py <argv>` with `cwd` pinned to the caller-supplied
 * session workspace path, so findings/report JSON the script writes land beside the draft under
 * audit rather than in a global temp directory.
 */
export async function runStage(ctx: Context, args: RunStageArgs): Promise<LegalStageResult> {
  const script = path.join(args.skillRoot, SCRIPT_BY_STAGE[args.stage])
  const handle = ctx.subprocess.spawn({
    argv: ['python3', script, ...args.argv],
    cwd: args.cwd,
    stdio: {
      stdin: 'ignore',
      stdout: collect(),
      stderr: collect(),
    },
    graceMs: 5000,
    signal: args.signal,
  })
  const outcome = await handle.done
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  return {
    skill: args.skill,
    stage: args.stage,
    exitCode: outcome.exitCode,
    json: parseJsonOutput(stdout),
    stdout,
    stderr,
  }
}

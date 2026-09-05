/**
 * Model-facing tools for the adopted legal skills (`patent-audit`, `patent-examine`,
 * `patent-workaround`, `.agents/skills/`): a structured intake form over the `ctx.legalIntake` seam,
 * a wrapper that runs a skill's reporting-stage script and returns its JSON instead of raw stdout,
 * and a gate-ledger reader for the adversarial checkpoints `patent-examine`/`patent-workaround`
 * already define. See `docs/legal-skills-design.md` for the skills' own pipeline design.
 *
 * @module @deepseek-ai/dsh-legal-skills-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import '@deepseek-ai/dsh-subprocess'
import { buildIntakeSections } from './fields.ts'
import { readGateStatus } from './gate-status.ts'
import { LegalIntakeService } from './legal-intake.ts'
import { runStage } from './run-stage.ts'

export const name = 'legal-skills-tools'
export const inject = ['tools', 'subprocess']

export * from './legal-intake.ts'
export * from './types.ts'
export { buildIntakeSections } from './fields.ts'
export type { GateStatusArgs, LegalGate, LegalGatedSkillName, LegalGateStatus } from './gate-status.ts'
export type { LegalStageName, LegalStageResult, RunStageArgs } from './run-stage.ts'

const LEGAL_SKILL_NAMES = ['patent-audit', 'patent-examine', 'patent-workaround'] as const
const GATED_SKILL_NAMES = ['patent-examine', 'patent-workaround'] as const
const STAGE_NAMES = ['prepass', 'synthesize'] as const

export function apply(ctx: Context): void {
  ctx.plugin(LegalIntakeService)

  ctx.tools.register(defineTool({
    name: 'legal_intake_form',
    description: 'Present the structured intake form for one adopted legal skill (patent-audit, '
      + 'patent-examine, patent-workaround) and wait for the human to submit it. Use this instead of '
      + 'asking intake questions in prose — an intake template has dozens of fields and the human '
      + "should fill them as a form, not a back-and-forth. Leave a field's answer unset rather than "
      + 'guessing; the skills treat an unset intake fact as an honest cannot_assess, never a pass.',
    parameters: {
      skill: {
        type: 'string',
        required: true,
        description: 'Which adopted skill this intake is for.',
        enum: [...LEGAL_SKILL_NAMES],
      },
      skill_root: {
        type: 'string',
        required: true,
        description: 'Path to the skill directory (e.g. .agents/skills/patent-audit) containing assets/*intake.yaml.',
      },
      intake_file: {
        type: 'string',
        required: true,
        description: "Contents of the skill's intake YAML template (assets/intake.yaml or the skill's equivalent).",
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          values: { type: 'object', required: true, additionalProperties: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const skill = args.skill
      const sections = buildIntakeSections(skill, args.intake_file)
      const answer = await ctx.legalIntake.request({
        skill,
        sections,
        ...exec.agent !== undefined ? { agent: exec.agent } : {},
        signal: exec.signal,
      })
      return { values: answer.values }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'legal_run_stage',
    description: 'Run one reporting stage of an adopted legal skill (prepass or synthesize) and '
      + 'return its structured JSON output, instead of running the script through bash and re-typing '
      + 'the result in prose. cwd is pinned to the session workspace so findings/report files land '
      + 'beside the draft under review.',
    parameters: {
      skill: { type: 'string', required: true, enum: [...LEGAL_SKILL_NAMES], description: 'Which adopted skill this stage belongs to.' },
      skill_root: { type: 'string', required: true, description: 'Path to the skill directory containing scripts/.' },
      stage: { type: 'string', required: true, enum: [...STAGE_NAMES], description: 'Which reporting-stage script to run.' },
      args: {
        type: 'array',
        required: true,
        description: 'CLI arguments for the stage script, e.g. ["--draft", "spec.md", "--workdir", "audit_run"].',
        items: { type: 'string' },
      },
      cwd: { type: 'string', required: true, description: 'Session workspace directory the script should run in.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          skill: { type: 'string', required: true },
          stage: { type: 'string', required: true },
          exitCode: { type: 'integer' },
          json: { type: 'json' },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const result = await runStage(ctx, {
        skill: args.skill,
        skillRoot: args.skill_root,
        stage: args.stage,
        argv: args.args,
        cwd: args.cwd,
        signal: exec.signal,
      })
      return {
        skill: result.skill,
        stage: result.stage,
        stdout: result.stdout,
        stderr: result.stderr,
        ...result.json !== undefined ? { json: result.json } : {},
        ...result.exitCode !== null ? { exitCode: result.exitCode } : {},
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'legal_gate_status',
    description: 'Read the current gate ledger for patent-examine (two-examiner hash agreement) or '
      + 'patent-workaround (8-gate integration adjudication). patent-audit has no separate gate '
      + 'ledger; use legal_run_stage with stage "synthesize" for its coverage/blocking accounting.',
    parameters: {
      skill: { type: 'string', required: true, enum: [...GATED_SKILL_NAMES], description: 'Which gated skill to read.' },
      skill_root: { type: 'string', required: true, description: 'Path to the skill directory containing scripts/.' },
      run_dir: { type: 'string', required: true, description: 'The --run-dir passed to the skill\'s state script.' },
      cwd: { type: 'string', required: true, description: 'Session workspace directory the script should run in.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          skill: { type: 'string', required: true },
          cleared: { type: 'boolean', required: true },
          gates: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                status: { type: 'string', required: true },
                evidence: { type: 'string' },
              },
            },
          },
          raw: { type: 'json' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      return readGateStatus(ctx, {
        skill: args.skill,
        skillRoot: args.skill_root,
        runDir: args.run_dir,
        cwd: args.cwd,
        signal: exec.signal,
      })
    },
  }))
}

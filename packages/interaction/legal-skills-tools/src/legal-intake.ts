/**
 * Service Definition for the legal-intake capability seam (`ctx.legalIntake`): a UI-backed
 * service for pausing the `legal_intake_form` tool call until a human submits a structured
 * intake form. Modeled directly on `@deepseek-ai/dsh-user-questions`'s `UserQuestionService`,
 * but form-shaped (grouped, typed fields) rather than question/answer-shaped, because an intake
 * template like `assets/intake.yaml` has dozens of fields no one wants to answer one
 * `ask_user_question` round trip at a time.
 *
 * @module @deepseek-ai/dsh-legal-skills-tools/legal-intake
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { LegalIntakeAnswer, LegalIntakeRequestEvent } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    legalIntake: LegalIntakeService
  }
}

export type { LegalIntakeField, LegalIntakeFieldKind, LegalIntakeFieldOption, LegalIntakeSection, LegalSkillName } from './types.ts'

export interface LegalIntakeRequest extends LegalIntakeRequestEvent {}

/** Stable error taxonomy for legal-intake failures. */
export class LegalIntakeError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'LegalIntakeError'
  }
}

function abortedIntake(cause?: unknown): LegalIntakeError {
  return new LegalIntakeError(
    'legal_intake_form was aborted before the user submitted the form',
    'INTAKE_ABORTED',
    cause === undefined ? undefined : { cause },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function restoreLegalIntakeError(reason: unknown): unknown {
  if (reason instanceof LegalIntakeError) return reason
  if (isRecord(reason)
    && reason.name === 'LegalIntakeError'
    && typeof reason.message === 'string'
    && typeof reason.code === 'string') {
    return new LegalIntakeError(reason.message, reason.code, { cause: reason })
  }
  return reason
}

/** `ctx.legalIntake`: validation plus the scoped answerer waterfall. */
export class LegalIntakeService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'legalIntake')
  }

  /**
   * Ask the scoped answerer waterfall and wait for the human-submitted form.
   *
   * @param request - Form sections, owner agent, and abort signal.
   * @returns The values the human submitted.
   * @throws {LegalIntakeError} code `INTAKE_ABORTED` when the supplied signal
   *   is already or becomes aborted, `EMPTY_SECTIONS` when no fields were
   *   derived from the intake template, `CALLER_NOT_LIVE` when a supplied
   *   agent is not the registry's exact live instance, or `DELEGATED_CALLER`
   *   when that live agent is owned by another agent.
   */
  async request(request: LegalIntakeRequest): Promise<LegalIntakeAnswer> {
    if (request.signal?.aborted) {
      throw abortedIntake()
    }
    if (request.sections.length === 0 || request.sections.every(section => section.fields.length === 0)) {
      throw new LegalIntakeError('legal_intake_form requires at least one field', 'EMPTY_SECTIONS')
    }
    const agent = request.agent
    if (agent !== undefined) {
      const agents = this.ctx.get('agents')
      if (agents === undefined || agents.get(agent.id) !== agent) {
        throw new LegalIntakeError(
          'human interaction requires the exact live calling agent when an agent is supplied',
          'CALLER_NOT_LIVE')
      }
      if (agent.session.header.origin === 'subagent') {
        throw new LegalIntakeError(
          'human interaction is unavailable while the calling agent is owned by another live agent; '
          + "include the unresolved intake gap in the child agent's final result",
          'DELEGATED_CALLER')
      }
    }
    const noAnswerer = () => Promise.reject(new LegalIntakeError(
      'no legal-intake answerer accepted the request',
      'NO_PROVIDER',
    ))
    try {
      return await (agent === undefined
        ? this.ctx.waterfall('legal-intake/request', request, noAnswerer)
        : this.ctx.waterfall(
          scopeTarget(agent, agent),
          'legal-intake/request',
          { ...request, agent },
          noAnswerer,
        ))
    } catch (error) {
      const restored = restoreLegalIntakeError(error)
      if (restored instanceof LegalIntakeError) throw restored
      if (request.signal?.aborted) {
        throw abortedIntake(error)
      }
      throw restored
    }
  }
}

export default LegalIntakeService

/**
 * Legal-skills web UI, browser half: a composer takeover for `legal_intake_form`
 * (mirrors `@deepseek-ai/dsh-client-ui-approval`'s Remote-waterfall composer pattern) plus two
 * keyed `tool.call.toolview` rows (mirrors `@deepseek-ai/dsh-client-ui-skill`'s dedicated row) for
 * `legal_run_stage`'s coverage/ranked-defect report and `legal_gate_status`'s gate ledger.
 * Host side: `@deepseek-ai/dsh-legal-skills-tools`; skill pipeline design: `docs/legal-skills-design.md`.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PendingInteractionPublisher } from '@deepseek-ai/dsh-client-ui-session/client'
import type { TypertClientEventListener } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { GateApprovalPanel } from './GateApprovalPanel.tsx'
import { IntakeFormView } from './IntakeFormView.tsx'
import { StageReportView } from './StageReportView.tsx'
import { PendingLegalIntake } from './contract/slots.ts'
import { en, zh } from './locales.ts'

export type { LegalIntakeComposerProps, LegalIntakePresentationRequest, PendingLegalIntake } from './contract/slots.ts'
export type { LegalSkillsKey } from './locales.ts'

/** Required services: Agent scopes, Remote Events, Session UI, Slot registry, and copy. */
export const inject = ['sessions', 'remote', 'uiSession', 'slots', 'locale']

const NS = 'legal-skills'

type LegalIntakeListener = TypertClientEventListener<'legal-intake/request'>
type ClientLegalIntakeRequest = Parameters<LegalIntakeListener>[0]
type ClientLegalIntakeNext = Parameters<LegalIntakeListener>[1]
type ClientLegalIntakeAnswer = Awaited<ReturnType<LegalIntakeListener>>

/* jscpd:ignore-start -- Legal-intake intentionally mirrors ui-approval/ui-user-questions' Remote waterfall lifecycle. */
/** Present one legal-intake request until the user submits it or its lifetime ends. */
async function answerLegalIntake(
  ctx: ClientContext,
  owner: ClientContext,
  request: ClientLegalIntakeRequest,
  next: ClientLegalIntakeNext,
  registerPendingInteraction: PendingInteractionPublisher<PendingLegalIntake>,
): Promise<ClientLegalIntakeAnswer> {
  const sessionId = ctx.sessions.scopeOf(owner)
  if (sessionId === undefined) return next()
  const pending = new PendingLegalIntake(sessionId, {
    skill: request.skill,
    sections: request.sections,
    ...request.signal === undefined ? {} : { signal: request.signal },
  })
  const completed = Promise.withResolvers<void>()
  const remove = registerPendingInteraction(pending, async () => {
    pending.delegate()
    await completed.promise
  })
  try {
    try {
      return await pending.result
    } catch (error) {
      if (pending.isDelegation(error)) return await next()
      throw error
    }
  } finally {
    remove()
    completed.resolve()
  }
}
/* jscpd:ignore-end */

/**
 * Client plugin body: install `legal-skills` copy, the intake composer takeover, and the two
 * report/gate keyed toolviews.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-legal-skills: dictionaries')

  const registerPendingInteraction = ctx.uiSession.registerPendingInteraction<PendingLegalIntake>(
    () => 0,
  )
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    priority: 1,
    select: ({ pendingInteraction }: ComposerChainProps): PendingLegalIntake | null =>
      pendingInteraction instanceof PendingLegalIntake ? pendingInteraction : null,
    locale: NS,
  }, IntakeFormView))

  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'legal_run_stage', locale: NS },
    StageReportView,
  ))
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'legal_gate_status', locale: NS },
    GateApprovalPanel,
  ))

  ctx.remote.$on('legal-intake/request', function (request, next) {
    return answerLegalIntake(ctx, this, request, next, registerPendingInteraction)
  })
}

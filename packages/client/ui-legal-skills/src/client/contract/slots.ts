/** Legal-intake composer takeover contract: one answerable presentation of a pending `ctx.legalIntake.request()`. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { LegalIntakeAnswer, LegalIntakeSection, LegalSkillName } from '@deepseek-ai/dsh-legal-skills-tools'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LegalSkillsKey } from '../locales.ts'

/* jscpd:ignore-start -- Legal-intake intentionally mirrors ui-approval/ui-user-questions' independent pending-settlement lifecycle. */
function settlePendingComposer(settle: () => void, failureMessage: string): Promise<void> {
  try {
    settle()
    return Promise.resolve()
  } catch (error) {
    return Promise.reject(error instanceof Error
      ? error
      : new Error(failureMessage, { cause: error }))
  }
}
/* jscpd:ignore-end */

declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    /** Pending legal-intake form request. */
    'legal-intake': PendingLegalIntake
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Legal-skills intake/report/gate copy, shared by every view in this package. */
    'legal-skills': LegalSkillsKey
  }
}

/** Client-visible fields of a legal-intake request projected through Remote Events. */
export interface LegalIntakePresentationRequest {
  readonly skill: LegalSkillName
  readonly sections: readonly LegalIntakeSection[]
  readonly signal?: AbortSignal
}

let nextLegalIntakeKey = 0

/** One answerable Client presentation of a pending Host `ctx.legalIntake.request()` waterfall. */
export class PendingLegalIntake {
  /** Domain discriminator used by Session pending-interaction consumers. */
  readonly kind = 'legal-intake' as const
  /** Opaque render identity and one-shot remount axis. */
  readonly key: string
  /** Which adopted skill this intake belongs to. */
  readonly skill: LegalSkillName
  /** Grouped, typed form sections derived from the skill's intake template. */
  readonly sections: readonly LegalIntakeSection[]
  /** Result returned by the Remote Event listener to the Host waterfall. */
  readonly result: Promise<LegalIntakeAnswer>

  readonly #resolve: (answer: LegalIntakeAnswer) => void
  readonly #reject: (reason: unknown) => void
  readonly #signal: AbortSignal | undefined
  readonly #onAbort: (() => void) | undefined
  readonly #delegated = Symbol('pending legal intake delegated')
  #settled = false

  /**
   * @param sessionId - Agent/Session identity owning the scoped request.
   * @param request - Host legal-intake request projected through the Remote Event.
   */
  constructor(readonly sessionId: SessionId, request: LegalIntakePresentationRequest) {
    nextLegalIntakeKey += 1
    this.key = `legal-intake:${String(nextLegalIntakeKey)}`
    this.skill = request.skill
    this.sections = request.sections
    const completion = Promise.withResolvers<LegalIntakeAnswer>()
    this.result = completion.promise
    this.#resolve = completion.resolve
    this.#reject = completion.reject
    this.#signal = request.signal
    if (request.signal === undefined) {
      this.#onAbort = undefined
      return
    }
    const onAbort = (): void => {
      this.abort(request.signal?.reason ?? new Error('legal-intake request was aborted'))
    }
    this.#onAbort = onAbort
    request.signal.addEventListener('abort', onAbort, { once: true })
    if (request.signal.aborted) onAbort()
  }

  /**
   * Resolve the Host waterfall with the human-submitted intake values.
   * @param answer - complete submitted form values.
   */
  answer(answer: LegalIntakeAnswer): Promise<void> {
    return settlePendingComposer(() => {
      this.finish(() => { this.#resolve(answer) })
    }, 'pending legal intake settlement failed')
  }

  /** Delegate an unanswered request to the next waterfall listener. */
  delegate(): void {
    if (this.#settled) return
    this.finish(() => { this.#reject(this.#delegated) })
  }

  /**
   * Test whether a rejection requests waterfall delegation.
   * @param reason - rejection received from {@link PendingLegalIntake.result}.
   * @returns whether {@link PendingLegalIntake.delegate} produced it.
   */
  isDelegation(reason: unknown): boolean {
    return reason === this.#delegated
  }

  /**
   * End an unanswered presentation when its transport, scope, or plugin lifetime ends.
   * @param reason - rejection exposed to the waiting Remote Event listener.
   */
  abort(reason: unknown): void {
    if (this.#settled) return
    this.finish(() => { this.#reject(reason) })
  }

  private finish(settle: () => void): void {
    if (this.#settled) throw new Error(`pending legal intake ${this.key} is already settled`)
    this.#settled = true
    if (this.#signal !== undefined && this.#onAbort !== undefined) {
      this.#signal.removeEventListener('abort', this.#onAbort)
    }
    settle()
  }
}

/** Full props of the legal-intake composer takeover. */
export type LegalIntakeComposerProps =
  PropsRuntime<'conversation.composer'>
  & { matched: PendingLegalIntake }
  & PropsLocale<'legal-skills'>

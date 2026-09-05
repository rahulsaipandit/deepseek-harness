/** Client-safe legal-intake and legal-stage types. @module @deepseek-ai/dsh-legal-skills-tools/types */

import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** The three adopted legal skills this package serves. */
export type LegalSkillName = 'patent-audit' | 'patent-examine' | 'patent-workaround'

/** How one intake field should be presented and validated. */
export type LegalIntakeFieldKind = 'text' | 'date' | 'boolean' | 'select'

/** One selectable value for a `select` field. */
export interface LegalIntakeFieldOption {
  value: string
  label: string
}

/** One field in an intake form, derived from a skill's `assets/*intake.yaml` template. */
export interface LegalIntakeField {
  /** Dotted path into the submitted values object, e.g. `inventors.0.name`. */
  key: string
  label: string
  kind: LegalIntakeFieldKind
  /** Guidance carried over from the source YAML comment, when present. */
  help?: string
  options?: LegalIntakeFieldOption[]
  /** True when this field repeats per list entry (e.g. one row per inventor). */
  repeat?: boolean
}

/** A named group of related fields, mirroring the source YAML's comment-delimited sections. */
export interface LegalIntakeSection {
  title: string
  fields: LegalIntakeField[]
}

/** Client-safe payload declared for the legal-intake answerer waterfall. */
export interface LegalIntakeRequestEvent {
  skill: LegalSkillName
  sections: LegalIntakeSection[]
  agent?: Agent
  signal?: AbortSignal
}

/** The human's submitted intake values, keyed by field `key`. */
export interface LegalIntakeAnswer {
  values: Record<string, JsonValue>
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Ask composed answerers for a submitted legal-intake form. Return an
     * answer to claim the request or call `next()` to delegate.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped
     * listeners receive only that agent.
     * @param request - pending legal-intake request.
     * @mode waterfall
     */
    'legal-intake/request'(
      this: Scoped<Agent>,
      request: LegalIntakeRequestEvent,
      next: () => Promise<LegalIntakeAnswer>,
    ): Promise<LegalIntakeAnswer>
  }
}

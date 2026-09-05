/**
 * Derives a typed {@link LegalIntakeSection} form spec from one of the adopted skills'
 * `assets/*intake.yaml` templates, so `legal_intake_form` never hand-maintains field lists that
 * would drift from the shipped skill.
 *
 * @module @deepseek-ai/dsh-legal-skills-tools/fields
 */

import yaml from 'js-yaml'
import type { LegalIntakeField, LegalIntakeFieldKind, LegalIntakeFieldOption, LegalIntakeSection, LegalSkillName } from './types.ts'

/** Comment-delimited section header, e.g. `# ---------------------------------------- the filing`. */
const SECTION_HEADER = /^#\s*-{3,}\s*(.*\S)\s*$/
/** Trailing inline comment on a `key: value` line, used as field help text. */
const TRAILING_COMMENT = /^([^#]*?)\s*#\s*(.*)$/

function titleCase(text: string): string {
  return text.replace(/\b\w/g, char => char.toUpperCase())
}

function labelFor(key: string): string {
  const leaf = key.split('.').pop() ?? key
  return titleCase(leaf.replace(/_/g, ' '))
}

function isBooleanHelp(help: string): boolean {
  return /^true\s*\|\s*false(\s*\|\s*(unknown|n\/?a))?\b/i.test(help.trim())
}

function optionsFrom(help: string | undefined): LegalIntakeFieldOption[] | undefined {
  if (help === undefined || isBooleanHelp(help)) return undefined
  const stem = (help.split('—')[0] ?? help).split('-')[0]?.trim() ?? ''
  if (!/^\w+(\s*\|\s*\w+)+$/.test(stem)) return undefined
  return stem.split('|').map(value => value.trim()).map(value => ({ value, label: titleCase(value.replace(/_/g, ' ')) }))
}

function kindFor(key: string, help: string | undefined): LegalIntakeFieldKind {
  if (help !== undefined && isBooleanHelp(help)) return 'boolean'
  const options = optionsFrom(help)
  if (options !== undefined) return 'select'
  if (/date$/i.test(key)) return 'date'
  return 'text'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

interface HelpAndSections {
  sectionOf: Map<string, string>
  helpOf: Map<string, string>
}

/**
 * Extracts, per top-level YAML key, the section header active above it and the trailing inline
 * comment on its own line (used as field help/options), by scanning the raw template text once.
 * `js-yaml` discards comments entirely, so structure and help text are gathered separately and
 * joined by key.
 */
function scanHelpAndSections(source: string): HelpAndSections {
  const sectionOf = new Map<string, string>()
  const helpOf = new Map<string, string>()
  let currentSection = 'Intake'
  for (const line of source.split(/\r?\n/)) {
    const header = SECTION_HEADER.exec(line)
    const headerText = header?.[1]
    if (headerText !== undefined) {
      currentSection = titleCase(headerText.replace(/_/g, ' '))
      continue
    }
    const keyMatch = /^([A-Za-z_]\w*):/.exec(line)
    const key = keyMatch?.[1]
    if (key === undefined) continue
    sectionOf.set(key, currentSection)
    const commentMatch = TRAILING_COMMENT.exec(line)
    const comment = commentMatch?.[2]
    if (comment !== undefined && comment.length > 0) helpOf.set(key, comment.trim())
  }
  return { sectionOf, helpOf }
}

function fieldsFromValue(
  key: string,
  value: unknown,
  help: string | undefined,
  repeat: boolean,
  out: LegalIntakeField[],
): void {
  if (isUnknownArray(value)) {
    const sample: unknown = value[0]
    if (isRecord(sample)) {
      for (const [childKey, childValue] of Object.entries(sample)) {
        fieldsFromValue(`${key}.0.${childKey}`, childValue, undefined, true, out)
      }
      return
    }
    out.push({ key, label: labelFor(key), kind: kindFor(key, help), ...help !== undefined ? { help } : {}, repeat: true })
    return
  }
  if (isRecord(value)) {
    for (const [childKey, childValue] of Object.entries(value)) {
      fieldsFromValue(`${key}.${childKey}`, childValue, undefined, repeat, out)
    }
    return
  }
  const options = optionsFrom(help)
  out.push({
    key,
    label: labelFor(key),
    kind: kindFor(key, help),
    ...help !== undefined ? { help } : {},
    ...options !== undefined ? { options } : {},
    ...repeat ? { repeat } : {},
  })
}

/**
 * Parses one skill's intake YAML template into grouped, typed form sections.
 * @param skill - which adopted skill this template belongs to (carried through for the caller's own routing; not otherwise used here).
 * @param source - raw contents of the skill's `assets/*intake.yaml`.
 */
export function buildIntakeSections(skill: LegalSkillName, source: string): LegalIntakeSection[] {
  void skill
  const parsed: unknown = yaml.load(source)
  if (!isRecord(parsed)) return []
  const { sectionOf, helpOf } = scanHelpAndSections(source)
  const bySection = new Map<string, LegalIntakeField[]>()
  for (const [key, value] of Object.entries(parsed)) {
    const fields: LegalIntakeField[] = []
    fieldsFromValue(key, value, helpOf.get(key), false, fields)
    const title = sectionOf.get(key) ?? 'Intake'
    const bucket = bySection.get(title) ?? []
    bucket.push(...fields)
    bySection.set(title, bucket)
  }
  return [...bySection.entries()].map(([title, fields]) => ({ title, fields }))
}

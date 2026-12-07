/**
 * Exposes video_explainer's `.claude/skills` to dsh without copying them. dsh accepts only kebab-case skill
 * names, and the video_explainer skills use underscores (`video_make_core`), so each skill is offered under a
 * hyphenated alias and other skills' names inside bodies are rewritten to match. The folder stays the single source.
 * @module
 */

import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The registry's name rule (`packages/skill/skill`). */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Provider name in `ctx.skills`. */
export const SKILL_PROVIDER = 'video-explainer-skills'

/** One skill folder as scanned. */
export interface ScannedSkill {
  readonly name: string
  readonly alias: string
  readonly description: string
  readonly file: string
  readonly body: string
}

/**
 * The dsh-valid spelling of a skill name.
 * @param name - the name in the skill's frontmatter.
 */
export function toAlias(name: string): string {
  return name.replace(/_/g, '-').toLowerCase()
}

function unquote(value: string): string {
  const v = value.trim()
  return v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) ? v.slice(1, -1) : v
}

/**
 * Read `name` and `description` from the leading frontmatter block. Supports single-line values and `>` / `|`
 * block scalars; other keys (such as nested `metadata`) are ignored.
 * @param text - the SKILL.md contents.
 * @returns the fields and the body after the block, or `undefined` when there is no frontmatter.
 */
export function parseFrontmatter(text: string): { name?: string; description?: string; body: string } | undefined {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return undefined
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end < 0) return undefined
  const fields: Record<string, string> = {}
  for (let i = 1; i < end; i++) {
    const match = /^(name|description):\s*(.*)$/.exec(lines[i] ?? '')
    if (match === null) continue
    const key = match[1] as string
    const value = (match[2] ?? '').trim()
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      const block: string[] = []
      while (i + 1 < end && /^\s+\S/.test(lines[i + 1] ?? '')) block.push((lines[++i] ?? '').trim())
      fields[key] = block.join(' ')
    } else {
      fields[key] = unquote(value)
    }
  }
  return { ...fields['name'] !== undefined ? { name: fields['name'] } : {}, ...fields['description'] !== undefined ? { description: fields['description'] } : {}, body: lines.slice(end + 1).join('\n') }
}

/** A character that continues a skill name or marks a path (either slash), so such text is not rewritten. */
const NAME_CHAR = '[A-Za-z0-9_/' + String.fromCharCode(92, 92) + '-]'

/**
 * Replace each known skill name that appears as a whole word with its alias.
 * @param body - skill body text.
 * @param names - original names of every skill in the folder.
 */
export function rewriteBody(body: string, names: readonly string[]): string {
  const renames = names.filter(name => toAlias(name) !== name).sort((a, b) => b.length - a.length)
  let out = body
  for (const name of renames) {
    out = out.replace(new RegExp(`(?<!${NAME_CHAR})${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${NAME_CHAR})`, 'g'), toAlias(name))
  }
  return out
}

/** The scan result: usable skills and the folders that were skipped, each with a reason. */
export interface ScanResult {
  readonly skills: ScannedSkill[]
  readonly skipped: { folder: string; reason: string }[]
}

/**
 * Scan `<dir>/*\/SKILL.md`. A folder that cannot be offered is reported in `skipped`, never silently dropped.
 * @param dir - the skills folder.
 */
export async function scanSkills(dir: string): Promise<ScanResult> {
  const skills: ScannedSkill[] = []
  const skipped: ScanResult['skipped'] = []
  const seen = new Set<string>()
  for (const entry of (await readdir(dir, { withFileTypes: true })).filter(e => e.isDirectory() || e.isSymbolicLink()).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(dir, entry.name, 'SKILL.md')
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      skipped.push({ folder: entry.name, reason: 'no SKILL.md' })
      continue
    }
    const parsed = parseFrontmatter(text)
    if (parsed === undefined || parsed.name === undefined || parsed.description === undefined) {
      skipped.push({ folder: entry.name, reason: 'frontmatter needs name and description' })
      continue
    }
    const alias = toAlias(parsed.name)
    if (!SKILL_NAME.test(alias)) {
      skipped.push({ folder: entry.name, reason: `alias "${alias}" is not kebab-case` })
      continue
    }
    if (seen.has(alias)) {
      skipped.push({ folder: entry.name, reason: `alias "${alias}" is already taken` })
      continue
    }
    seen.add(alias)
    skills.push({ name: parsed.name, alias, description: parsed.description, file, body: parsed.body })
  }
  return { skills, skipped }
}

/** The part of a skill candidate and definition this provider produces. */
export interface VeSkillSummary {
  readonly name: string
  readonly description: string
  readonly invocation: { readonly modelInvocable: boolean; readonly userInvocable: boolean }
  readonly source: string
  readonly provider: string
  readonly path: string
  readonly resourceBase: { readonly kind: 'directory'; readonly path: string }
  readonly rank: number
  readonly locator: string
}

/** The provider shape `ctx.skills.registerProvider` expects, minus registry-owned typing. */
export interface VeSkillProvider {
  readonly name: string
  list(): Promise<VeSkillSummary[]>
  get(candidate: VeSkillSummary): Promise<(VeSkillSummary & { content: string }) | undefined>
}

/**
 * Build the provider. `list` rescans each time so edits to the folder show up; `get` rereads the body.
 * @param dir - the video_explainer skills folder.
 * @param rank - rank within the custom layer (the local provider uses 300 for `customSkillDirs`).
 */
export function createSkillProvider(dir: string, rank = 300): VeSkillProvider {
  const summarize = (skill: ScannedSkill): VeSkillSummary => ({
    name: skill.alias,
    description: skill.description,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'custom',
    provider: SKILL_PROVIDER,
    path: skill.file,
    resourceBase: { kind: 'directory', path: dirname(skill.file) },
    rank,
    locator: skill.alias,
  })
  return {
    name: SKILL_PROVIDER,
    async list() {
      return (await scanSkills(dir)).skills.map(summarize)
    },
    async get(candidate) {
      const { skills } = await scanSkills(dir)
      const skill = skills.find(s => s.alias === candidate.locator)
      if (skill === undefined) return undefined
      return { ...summarize(skill), content: rewriteBody(skill.body, skills.map(s => s.name)) }
    },
  }
}

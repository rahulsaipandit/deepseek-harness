/**
 * Reads video_explainer's `capabilities.json` and decides which capabilities need a human yes.
 * No capability is hard-coded: everything here is derived from the manifest.
 * @module
 */

import { readFile } from 'node:fs/promises'

/** One parameter of a capability as the manifest lists it. */
export interface CapabilityParam {
  readonly name: string
  readonly positional: boolean
  readonly required: boolean
  readonly schema: Readonly<Record<string, unknown>>
}

/** One manifest entry. Only the fields the adapter reads are typed. */
export interface Capability {
  readonly id: string
  readonly kind: string
  readonly summary: string
  readonly tool_name: string
  readonly params: readonly CapabilityParam[]
  readonly classified: boolean
  readonly long_running: boolean
  readonly outward_facing: boolean
  readonly paid_or_off_machine: boolean
  readonly needs_approval: boolean
}

/** The parsed manifest. */
export interface Manifest {
  readonly capabilities: readonly Capability[]
  /** `contract.python` from the manifest (relative to the repo root), when present. */
  readonly python?: string
}

const BOOLEAN_FIELDS = ['classified', 'long_running', 'outward_facing', 'paid_or_off_machine', 'needs_approval'] as const
const STRING_FIELDS = ['id', 'kind', 'tool_name'] as const

/** Shown for a capability whose manifest summary is empty (12 script entries have no docstring). */
export const NO_SUMMARY = '(no description in the manifest)'

/**
 * Validate manifest JSON text. Refuses duplicate ids or tool names so a lookup can never be ambiguous.
 * @param text - the file contents.
 * @returns the typed manifest.
 * @throws Error naming the first problem found.
 */
export function parseManifest(text: string): Manifest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Error(`video-explainer: manifest is not valid JSON: ${String(error)}`)
  }
  const list = (raw as { capabilities?: unknown } | null)?.capabilities
  if (!Array.isArray(list) || list.length === 0) throw new Error('video-explainer: manifest has no capabilities array')
  const ids = new Set<string>()
  const toolNames = new Set<string>()
  for (const [index, entry] of list.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error(`video-explainer: capability #${index} is not an object`)
    const cap = entry as Record<string, unknown>
    for (const field of STRING_FIELDS) {
      if (typeof cap[field] !== 'string' || cap[field] === '') throw new Error(`video-explainer: capability #${index} lacks string field "${field}"`)
    }
    for (const field of BOOLEAN_FIELDS) {
      if (typeof cap[field] !== 'boolean') throw new Error(`video-explainer: capability ${String(cap['id'])} lacks boolean field "${field}"`)
    }
    if (typeof cap['summary'] !== 'string') throw new Error(`video-explainer: capability ${String(cap['id'])} lacks string field "summary"`)
    if (cap['summary'] === '') cap['summary'] = NO_SUMMARY
    // A script without argparse has `params: null`; that means no parameters.
    if (cap['params'] === null || cap['params'] === undefined) cap['params'] = []
    if (!Array.isArray(cap['params'])) throw new Error(`video-explainer: capability ${String(cap['id'])} has a params field that is not a list`)
    for (const param of cap['params'] as Record<string, unknown>[]) {
      const ok = typeof param === 'object' && param !== null && typeof param['name'] === 'string' && typeof param['required'] === 'boolean'
        && typeof param['positional'] === 'boolean' && typeof param['schema'] === 'object' && param['schema'] !== null
      if (!ok) throw new Error(`video-explainer: capability ${String(cap['id'])} has a malformed parameter entry`)
    }
    const id = cap['id'] as string
    const toolName = cap['tool_name'] as string
    if (ids.has(id) || toolNames.has(toolName)) throw new Error(`video-explainer: duplicate capability "${id}"`)
    ids.add(id)
    toolNames.add(toolName)
  }
  const python = (raw as { contract?: { python?: unknown } }).contract?.python
  return { capabilities: list as Capability[], ...typeof python === 'string' && python !== '' ? { python } : {} }
}

/**
 * Read and validate the manifest file.
 * @param path - absolute path to `capabilities.json`.
 */
export async function loadManifest(path: string): Promise<Manifest> {
  return parseManifest(await readFile(path, 'utf8'))
}

/**
 * Find a capability by id (`cli.create`) or tool name (`cli_create`).
 * @param manifest - the parsed manifest.
 * @param ref - either spelling.
 * @returns the entry, or `undefined`.
 */
export function findCapability(manifest: Manifest, ref: string): Capability | undefined {
  return manifest.capabilities.find(cap => cap.id === ref || cap.tool_name === ref)
}

/**
 * Why a call needs a human yes. Empty means it may run without asking.
 * An unclassified capability is treated as needing approval: the manifest says its flags were not reviewed.
 * @param cap - the capability.
 */
export function approvalReasons(cap: Capability): string[] {
  const reasons: string[] = []
  if (cap.needs_approval) reasons.push('the manifest marks it as needing approval')
  if (cap.outward_facing) reasons.push('it is outward-facing (publishes or sends something)')
  if (cap.paid_or_off_machine) reasons.push('it is paid or sends data off this machine')
  if (!cap.classified) reasons.push('its flags were never reviewed (unclassified)')
  return reasons
}

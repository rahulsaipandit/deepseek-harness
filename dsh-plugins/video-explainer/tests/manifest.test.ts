import { describe, expect, it } from 'vitest'
import { approvalReasons, findCapability, NO_SUMMARY, parseManifest } from '../src/manifest.ts'
import { cap, manifest } from './fixtures.ts'

describe('parseManifest', () => {
  const good = JSON.stringify({ contract: { python: '.venv/Scripts/python.exe' }, capabilities: [cap({ id: 'cli.a' })] })

  it('accepts a valid manifest and reads contract.python', () => {
    const parsed = parseManifest(good)
    expect(parsed.capabilities).toHaveLength(1)
    expect(parsed.python).toBe('.venv/Scripts/python.exe')
  })
  it('refuses invalid JSON, a missing list, a missing field and duplicates', () => {
    expect(() => parseManifest('{')).toThrow(/not valid JSON/)
    expect(() => parseManifest('{}')).toThrow(/no capabilities/)
    expect(() => parseManifest(JSON.stringify({ capabilities: [{ id: 'x' }] }))).toThrow(/lacks string field/)
    const noFlag = { ...cap({ id: 'cli.a' }) } as unknown as Record<string, unknown>
    delete noFlag['long_running']
    expect(() => parseManifest(JSON.stringify({ capabilities: [noFlag] }))).toThrow(/lacks boolean field "long_running"/)
    expect(() => parseManifest(JSON.stringify({ capabilities: [cap({ id: 'cli.a' }), cap({ id: 'cli.a' })] }))).toThrow(/duplicate/)
  })
})

describe('parseManifest with an empty summary', () => {
  it('accepts it and substitutes a placeholder, but still refuses a non-string summary', () => {
    const parsed = parseManifest(JSON.stringify({ capabilities: [{ ...cap({ id: 'script.x' }), summary: '' }] }))
    expect(parsed.capabilities[0]?.summary).toBe(NO_SUMMARY)
    expect(() => parseManifest(JSON.stringify({ capabilities: [{ ...cap({ id: 'script.x' }), summary: 5 }] }))).toThrow(/"summary"/)
  })
})

describe('parseManifest entries', () => {
  it('names the capability number when an entry is not an object', () => {
    expect(() => parseManifest(JSON.stringify({ capabilities: [null] }))).toThrow(/capability #0 is not an object/)
  })
})

describe('parseManifest params', () => {
  it('treats null or missing params as no parameters', () => {
    const base = cap({ id: 'script.x' }) as unknown as Record<string, unknown>
    expect(parseManifest(JSON.stringify({ capabilities: [{ ...base, params: null }] })).capabilities[0]?.params).toEqual([])
    const noParams = { ...base }
    delete noParams['params']
    expect(parseManifest(JSON.stringify({ capabilities: [noParams] })).capabilities[0]?.params).toEqual([])
  })
  it('refuses params that are not a list and malformed parameter entries', () => {
    const base = cap({ id: 'script.x' }) as unknown as Record<string, unknown>
    expect(() => parseManifest(JSON.stringify({ capabilities: [{ ...base, params: 'x' }] }))).toThrow(/not a list/)
    expect(() => parseManifest(JSON.stringify({ capabilities: [{ ...base, params: [{ name: 'a' }] }] }))).toThrow(/malformed parameter/)
  })
})

describe('findCapability and approvalReasons', () => {
  it('finds by id or tool name', () => {
    expect(findCapability(manifest, 'cli.create')?.id).toBe('cli.create')
    expect(findCapability(manifest, 'cli_create')?.id).toBe('cli.create')
    expect(findCapability(manifest, 'nope')).toBeUndefined()
  })
  it('needs no approval for a local classified capability', () => {
    expect(approvalReasons(findCapability(manifest, 'cli.create')!)).toEqual([])
    expect(approvalReasons(findCapability(manifest, 'cli.render')!)).toEqual([])
  })
  it('asks for paid, outward and unclassified capabilities', () => {
    expect(approvalReasons(findCapability(manifest, 'cli.voiceover')!).join(' ')).toMatch(/paid or sends data/)
    expect(approvalReasons(findCapability(manifest, 'cli.publish')!).join(' ')).toMatch(/outward-facing/)
    expect(approvalReasons(findCapability(manifest, 'script.unreviewed')!).join(' ')).toMatch(/unclassified/)
  })
  it('asks for an outward capability even if the manifest forgot needs_approval', () => {
    expect(approvalReasons(cap({ id: 'x.y', outward_facing: true })).length).toBeGreaterThan(0)
  })
})

import { describe, expect, it } from 'vitest'
import { assertPython, Config, resolveConfig } from '../src/config.ts'
import { manifest } from './fixtures.ts'

const yes = () => true

describe('resolveConfig', () => {
  it('derives every path from repoRoot and the manifest contract', () => {
    const r = resolveConfig(Config({ repoRoot: 'D:/repo' }), manifest, yes)
    expect(r.manifestPath.replace(/\\/g, '/')).toBe('D:/repo/capabilities.json')
    expect(r.pythonPath.replace(/\\/g, '/')).toBe('D:/repo/.venv/Scripts/python.exe')
    expect(r.skillsDir.replace(/\\/g, '/')).toBe('D:/repo/.claude/skills')
    expect(r.guardScriptPath.replace(/\\/g, '/')).toBe('D:/repo/.claude/hooks/guard.py')
  })
  it('honours explicit overrides', () => {
    const r = resolveConfig(Config({ repoRoot: 'D:/repo', pythonPath: 'C:/py/python.exe' }), manifest, yes)
    expect(r.pythonPath.replace(/\\/g, '/')).toBe('C:/py/python.exe')
  })
  it('fails loudly on a relative root, a missing path, or a bad limit', () => {
    expect(() => resolveConfig(Config({ repoRoot: 'repo' }), manifest, yes)).toThrow(/absolute/)
    expect(() => resolveConfig(Config({ repoRoot: 'D:/repo' }), manifest, () => false)).toThrow(/does not exist/)
    expect(() => resolveConfig(Config({ repoRoot: 'D:/repo', runnerTimeoutS: 0 }), manifest, yes)).toThrow(/runnerTimeoutS/)
  })
  it('keeps a bare interpreter name as written and skips the existence check for it', () => {
    const r = resolveConfig(Config({ repoRoot: 'D:/repo', pythonPath: 'python' }), manifest, yes)
    expect(r.pythonPath).toBe('python')
    expect(() => assertPython(r, () => false)).not.toThrow()
  })
  it('refuses a timeout that setTimeout cannot hold', () => {
    expect(() => resolveConfig(Config({ repoRoot: 'D:/repo', jobTimeoutS: 3_000_000 }), manifest, yes)).toThrow(/jobTimeoutS must be at most/)
  })
  it('asks for pythonPath when the manifest has none, and checks that the interpreter exists', () => {
    const r = resolveConfig(Config({ repoRoot: 'D:/repo' }), { capabilities: manifest.capabilities }, yes)
    expect(() => assertPython(r, yes)).toThrow(/set pythonPath/)
    expect(() => assertPython(resolveConfig(Config({ repoRoot: 'D:/repo' }), manifest, yes), () => false)).toThrow(/not found/)
  })
})

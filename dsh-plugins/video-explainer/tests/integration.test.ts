/**
 * Runs against a real video_explainer checkout, only when VE_REPO_ROOT is set (it is read-only there). The guard
 * tests run a COPY of guard.py inside a temporary tree, so nothing is written to video_explainer.
 * Start Python only with the owner's yes: `VE_REPO_ROOT=D:/GAXON/video_explainer npm test`.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkCall, type GuardConfig } from '../src/guard.ts'
import { approvalReasons, findCapability, loadManifest } from '../src/manifest.ts'

const root = process.env['VE_REPO_ROOT']
const real = describe.skipIf(root === undefined)

real('real manifest', () => {
  it('parses, and every capability the manifest marks as needing approval has a reason to ask', async () => {
    const manifest = await loadManifest(join(root!, 'capabilities.json'))
    expect(manifest.capabilities.length).toBeGreaterThan(100)
    for (const cap of manifest.capabilities.filter(c => c.needs_approval)) expect(approvalReasons(cap).length).toBeGreaterThan(0)
    expect(approvalReasons(findCapability(manifest, 'cli_voiceover')!).length).toBeGreaterThan(0)
    expect(approvalReasons(findCapability(manifest, 'cli_list')!)).toEqual([])
  })
})

const realGuard = describe.skipIf(root === undefined || process.env['VE_RUN_GUARD'] !== '1')

realGuard('real guard.py in a temporary tree (four rules, strict approval, fail-closed)', () => {
  let tree: string
  let cfg: GuardConfig
  beforeAll(async () => {
    tree = mkdtempSync(join(tmpdir(), 've-guard-'))
    mkdirSync(join(tree, '.claude', 'hooks'), { recursive: true })
    mkdirSync(join(tree, 'projects', 'p'), { recursive: true })
    copyFileSync(join(root!, '.claude', 'hooks', 'guard.py'), join(tree, '.claude', 'hooks', 'guard.py'))
    // guard.py finds capabilities.json next to its own tree (rule 5); without it strict mode fails closed.
    copyFileSync(join(root!, 'capabilities.json'), join(tree, 'capabilities.json'))
    writeFileSync(join(tree, 'CLAUDE.md'), 'PAID_API_CALLS: disabled\n')
    writeFileSync(join(tree, 'projects', 'p', 'config.json'), JSON.stringify({ style_bundle: 'neon' }))
    const manifest = await loadManifest(join(root!, 'capabilities.json'))
    cfg = {
      pythonPath: resolve(root!, manifest.python ?? '.venv/Scripts/python.exe'),
      repoRoot: tree,
      guardScriptPath: join(tree, '.claude', 'hooks', 'guard.py'),
      timeoutMs: 20_000,
      outwardTools: ['imchat_send'],
    }
  })
  afterAll(() => { rmSync(tree, { recursive: true, force: true }) })
  const check = (tool: string, args: unknown) => checkCall(cfg, spawnSync, tool, args)

  it('allows a harmless command', () => {
    expect(check('bash', { command: 'ls' })).toBeUndefined()
  })
  it('rule 1: denies a paid API call from one-off code', () => {
    expect(check('bash', { command: "python -c \"import requests; requests.post('https://api.elevenlabs.io/v1/text-to-speech/x')\"" })).toMatch(/paid API/)
  })
  it('rule 2: denies sending an unreviewed video through a listed outward tool', () => {
    expect(check('imchat_send', { files: ['projects/p/final.mp4'] })).toMatch(/QC receipt/)
  })
  it('rule 3: denies a scene that imports another style bundle', () => {
    const file = join(tree, 'projects', 'p', 'scenes', 's.tsx')
    expect(check('write', { file_path: file, content: "import X from '../../../components/asciistory/Foo'" })).toMatch(/mix style bundles/)
  })
  it('rule 4: denies setting a key-based model variable', () => {
    expect(check('bash', { command: 'ANTHROPIC_API_KEY=sk-test python run.py' })).toMatch(/key-based|PAID_API_CALLS/)
  })
  it('pwsh: allows a harmless command', () => {
    expect(check('pwsh', { command: 'Get-ChildItem', description: 'list' })).toBeUndefined()
  })
  it('pwsh rule 1: denies a paid API call from one-off code', () => {
    expect(check('pwsh', { command: "python -c \"import requests; requests.post('https://api.elevenlabs.io/v1/text-to-speech/x')\"" })).toMatch(/paid API/)
  })
  it('pwsh rule 4: denies setting a key-based model variable', () => {
    expect(check('pwsh', { command: '$env:ANTHROPIC_API_KEY="sk-test"; python run.py' })).toMatch(/key-based|PAID_API_CALLS/)
  })
  it('apply_patch rule 3: denies a patch that adds a scene importing another style bundle', () => {
    const file = join(tree, 'projects', 'p', 'scenes', 's.tsx')
    const input = `*** Begin Patch\n*** Add File: ${file}\n+import X from '../../../components/asciistory/Foo'\n*** End Patch`
    expect(check('apply_patch', { input })).toMatch(/mix style bundles/)
  })
  it('apply_patch: allows a patch to a harmless file', () => {
    const input = `*** Begin Patch\n*** Add File: ${join(tree, 'notes.txt')}\n+hello\n*** End Patch`
    expect(check('apply_patch', { input })).toBeUndefined()
  })
  it('present rule 2: denies presenting an unreviewed video', () => {
    expect(check('present', { files: [{ path: 'projects/p/final.mp4' }] })).toMatch(/QC receipt/)
  })
  it('present: allows a non-media file', () => {
    expect(check('present', { files: [{ path: 'notes.txt' }] })).toBeUndefined()
  })
  it('rule 5 (strict approval): denies a shell run of an approval-gated capability', () => {
    expect(check('pwsh', { command: 'python -m src.cli voiceover p1' })).toMatch(/harness adapter \(ve_run\)/)
  })
  it('rule 5 (strict approval): allows a read-only capability from the shell', () => {
    expect(check('pwsh', { command: 'python -m src.cli list' })).toBeUndefined()
  })
  it('fails closed when the interpreter is missing', () => {
    expect(checkCall({ ...cfg, pythonPath: join(tree, 'no-such-python.exe') }, spawnSync, 'bash', { command: 'ls' })).toMatch(/could not run/)
  })
})

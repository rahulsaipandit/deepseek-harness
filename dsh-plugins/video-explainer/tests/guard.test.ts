import { describe, expect, it, vi } from 'vitest'
import { checkCall, runGuard, translateCalls, type GuardConfig, type SpawnSyncFn } from '../src/guard.ts'

const cfg: GuardConfig = { pythonPath: 'py', repoRoot: 'D:/repo', guardScriptPath: 'D:/repo/.claude/hooks/guard.py', timeoutMs: 5000, outwardTools: ['browser_navigate', 'imchat_send'] }

const reply = (r: { status?: number | null; stdout?: string; error?: Error }): SpawnSyncFn => (() => ({ status: r.status === undefined ? 0 : r.status, stdout: r.stdout ?? '', stderr: '', error: r.error })) as never
const deny = (reason: string) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })

describe('translateCalls', () => {
  it('maps bash, pwsh, write and edit to the names guard.py reads', () => {
    expect(translateCalls(cfg, 'bash', { command: 'ls' })).toEqual([{ tool_name: 'Bash', tool_input: { command: 'ls' } }])
    expect(translateCalls(cfg, 'pwsh', { command: 'Get-ChildItem' })).toEqual([{ tool_name: 'PowerShell', tool_input: { command: 'Get-ChildItem' } }])
    expect(translateCalls(cfg, 'write', { file_path: 'a.tsx', content: 'x' })).toEqual([{ tool_name: 'Write', tool_input: { file_path: 'a.tsx', content: 'x' } }])
    expect(translateCalls(cfg, 'edit', { file_path: 'a.tsx', old_string: 'x', new_string: 'y' })).toEqual([{ tool_name: 'Edit', tool_input: { file_path: 'a.tsx', new_string: 'y' } }])
    expect(translateCalls(cfg, 'str_replace_editor', { path: 'a.tsx', new_str: 'y' })).toEqual([{ tool_name: 'Edit', tool_input: { file_path: 'a.tsx', new_string: 'y' } }])
  })
  it('turns apply_patch into one Write per file, with only the added lines, and follows moves', () => {
    const input = ['*** Begin Patch', '*** Add File: projects/p/scenes/a.tsx', '+import X from "components/neon/X"', '+export {}', '*** Update File: old.ts', '@@', '-gone', '+kept', '*** Move to: projects/p/scenes/b.ts', '*** Delete File: trash.ts', '*** End Patch'].join('\n')
    expect(translateCalls(cfg, 'apply_patch', { input })).toEqual([
      { tool_name: 'Write', tool_input: { file_path: 'projects/p/scenes/a.tsx', content: 'import X from "components/neon/X"\nexport {}' } },
      { tool_name: 'Write', tool_input: { file_path: 'old.ts', content: 'kept' } },
      { tool_name: 'Write', tool_input: { file_path: 'projects/p/scenes/b.ts', content: 'kept' } },
      { tool_name: 'Write', tool_input: { file_path: 'trash.ts', content: '' } },
    ])
    expect(translateCalls(cfg, 'apply_patch', { input: 'not a patch' })).toEqual([])
    expect(translateCalls(cfg, 'apply_patch', {})).toEqual([])
  })
  it('maps present to SendUserFile so the QC-receipt rule covers it by default', () => {
    expect(translateCalls({ ...cfg, outwardTools: [] }, 'present', { files: ['projects/p/final.mp4', 'notes.md'] })).toEqual([{ tool_name: 'SendUserFile', tool_input: { files: ['projects/p/final.mp4', 'notes.md'] } }])
    expect(translateCalls(cfg, 'present', { files: [{ path: 'projects/p/final.mp4', description: 'cut' }] })).toEqual([{ tool_name: 'SendUserFile', tool_input: { files: ['projects/p/final.mp4'] } }])
    expect(translateCalls(cfg, 'present', { files: [] })).toEqual([])
  })
  it('ignores tools no rule watches', () => {
    expect(translateCalls(cfg, 'read', { file_path: 'a' })).toEqual([])
    expect(translateCalls(cfg, 'send_message', { agent: 'a', message: 'm' })).toEqual([])
  })
  it('turns a media path in an outward tool call into SendUserFile, nested paths included', () => {
    expect(translateCalls(cfg, 'browser_navigate', { url: 'https://x', upload: { file: 'projects/p/final.MP4' } })).toEqual([{ tool_name: 'SendUserFile', tool_input: { files: ['projects/p/final.MP4'] } }])
    expect(translateCalls(cfg, 'imchat_send', { files: ['a.wav', 'b.txt'] })[0]?.tool_input).toEqual({ files: ['a.wav'] })
  })
  it('lets an outward tool through when no media file is named, and ignores tools that are not listed as outward', () => {
    expect(translateCalls(cfg, 'browser_navigate', { url: 'https://x' })).toEqual([])
    expect(translateCalls(cfg, 'web_fetch', { url: 'https://x/a.mp4' })).toEqual([])
  })
})

describe('runGuard', () => {
  const call = { tool_name: 'Bash', tool_input: { command: 'ls' } }
  it('passes the call as JSON on stdin from the repo root', () => {
    const spy = vi.fn(reply({}))
    runGuard(cfg, spy as never, call)
    const [command, args, options] = spy.mock.calls[0] as unknown as [string, string[], { cwd: string; input: string; timeout: number }]
    expect([command, args, options.cwd, options.timeout]).toEqual(['py', [cfg.guardScriptPath], 'D:/repo', 5000])
    expect(JSON.parse(options.input)).toEqual(call)
  })
  it('turns on strict approval mode (guard.py rule 5) in the spawned environment', () => {
    const spy = vi.fn(reply({}))
    const previous = process.env['VE_GUARD_STRICT_APPROVAL']
    process.env['VE_GUARD_STRICT_APPROVAL'] = '0'
    try {
      runGuard(cfg, spy as never, call)
    } finally {
      if (previous === undefined) delete process.env['VE_GUARD_STRICT_APPROVAL']
      else process.env['VE_GUARD_STRICT_APPROVAL'] = previous
    }
    const options = spy.mock.calls[0]?.[2] as unknown as { env: NodeJS.ProcessEnv }
    expect(options.env['VE_GUARD_STRICT_APPROVAL']).toBe('1')
  })
  it('allows on exit 0 with no output', () => {
    expect(runGuard(cfg, reply({}), call)).toBeUndefined()
  })
  it('denies with the script reason on a deny decision', () => {
    expect(runGuard(cfg, reply({ stdout: deny('Repo guard: no paid calls') }), call)).toBe('Repo guard: no paid calls')
  })
  it.each([
    ['a spawn error', { error: new Error('ENOENT') }],
    ['a timeout (status null)', { status: null }],
    ['a nonzero exit', { status: 1 }],
    ['non-JSON output', { stdout: 'oops' }],
    ['an unknown decision', { stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask' } }) }],
    ['JSON without a decision', { stdout: '{}' }],
  ])('fails closed on %s', (_label, r) => {
    expect(runGuard(cfg, reply(r), call)).toMatch(/refused|denied/)
  })
})

describe('checkCall for several translated calls', () => {
  it('denies a patch when any one of its files is denied, and stops at the first denial', () => {
    let calls = 0
    const spy = ((_c: string, _a: string[], o: { input: string }) => {
      calls += 1
      const denied = JSON.parse(o.input).tool_input.file_path === 'bad.tsx'
      return { status: 0, stdout: denied ? deny('Repo guard: mixed bundles') : '', stderr: '' }
    }) as never
    const input = ['*** Begin Patch', '*** Add File: ok.tsx', '+a', '*** Add File: bad.tsx', '+b', '*** Add File: later.tsx', '+c', '*** End Patch'].join('\n')
    expect(checkCall(cfg, spy, 'apply_patch', { input })).toBe('Repo guard: mixed bundles')
    expect(calls).toBe(2)
  })
})

describe('checkCall', () => {
  it('never starts the script for a tool no rule watches', () => {
    const spy = vi.fn(reply({}))
    expect(checkCall(cfg, spy as never, 'read', {})).toBeUndefined()
    expect(spy).not.toHaveBeenCalled()
  })
  it.each([
    ['rule 1: paid API from one-off code', 'bash', { command: 'python -c "import requests; requests.post(\'https://api.elevenlabs.io/v1\')"' }],
    ['rule 2: unreviewed deliverable', 'imchat_send', { files: ['projects/p/final.mp4'] }],
    ['rule 3: mixed style bundles', 'write', { file_path: 'D:/repo/projects/p/scenes/a.tsx', content: "import x from 'neon-kit'" }],
    ['rule 4: key-based model call', 'bash', { command: 'ANTHROPIC_API_KEY=sk-x claude -p hi' }],
  ])('relays the denial for %s', (_label, tool, args) => {
    expect(checkCall(cfg, reply({ stdout: deny('Repo guard: denied') }), tool, args)).toBe('Repo guard: denied')
  })
})

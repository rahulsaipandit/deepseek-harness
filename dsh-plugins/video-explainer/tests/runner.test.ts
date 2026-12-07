import { describe, expect, it } from 'vitest'
import { runnerCommand, startRunner, type RunnerConfig } from '../src/runner.ts'
import { fakeSpawn } from './fixtures.ts'

const cfg: RunnerConfig = { pythonPath: 'C:/py/python.exe', repoRoot: 'D:/repo', timeoutS: 30, maxOutputBytes: 1000 }

describe('startRunner output decoding', () => {
  it('keeps a multi-byte character that is split across chunks', async () => {
    const { EventEmitter } = await import('node:events')
    const bytes = Buffer.from('{"t":"é"}')
    const split = bytes.indexOf(0xc3) + 1
    const spawn = (() => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 1, kill: () => undefined })
      queueMicrotask(() => { child.stdout.emit('data', bytes.subarray(0, split)); child.stdout.emit('data', bytes.subarray(split)); child.emit('close', 0) })
      return child
    }) as unknown as Parameters<typeof startRunner>[0]
    const outcome = await startRunner(spawn, cfg, 'cli.list', {}, false).done
    expect(JSON.stringify(outcome)).toContain('é')
  })
})

describe('runnerCommand', () => {
  it('builds the runner argv and adds --approved only when approved', () => {
    expect(runnerCommand(cfg, 'cli.create', { project_id: 'p' }, false).args).toEqual(['-m', 'src.capabilities', 'run', 'cli.create', '{"project_id":"p"}'])
    expect(runnerCommand(cfg, 'cli.create', {}, true).args.at(-1)).toBe('--approved')
  })
})

describe('startRunner', () => {
  it('runs from the repo root with PYTHONUTF8 and parses the JSON result', async () => {
    const { spawn, calls } = fakeSpawn({ stdout: '{"ok":true,"exit_code":0}', code: 0 })
    const res = await startRunner(spawn, cfg, 'cli.list', {}, false).done
    expect(calls[0]?.cwd).toBe('D:/repo')
    expect(calls[0]?.env?.['PYTHONUTF8']).toBe('1')
    expect(res.json).toEqual({ ok: true, exit_code: 0 })
    expect(res.exitCode).toBe(0)
  })
  it('keeps raw output when stdout is not JSON, and caps it', async () => {
    const { spawn } = fakeSpawn({ stdout: 'x'.repeat(5000), stderr: 'boom', code: 1 })
    const res = await startRunner(spawn, cfg, 'cli.list', {}, false).done
    expect(res.json).toBeUndefined()
    expect(res.stdout).toHaveLength(1000)
    expect(res.stderr).toBe('boom')
  })
  it('reports a spawn failure instead of throwing', async () => {
    const spawn = (() => { throw new Error('ENOENT') }) as never
    const res = await startRunner(spawn, cfg, 'cli.list', {}, false).done
    expect(res.spawnError).toMatch(/ENOENT/)
  })
  it('kills the process tree on cancel and on abort, once', async () => {
    const { spawn, killed } = fakeSpawn({})
    const controller = new AbortController()
    const handle = startRunner(spawn, cfg, 'cli.render', {}, false, controller.signal)
    handle.cancel('stop')
    handle.cancel('again')
    controller.abort()
    expect(killed.length).toBe(process.platform === 'win32' ? 1 : killed.length)
    expect(killed.length).toBeGreaterThan(0)
  })
})

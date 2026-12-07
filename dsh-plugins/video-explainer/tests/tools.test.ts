import { describe, expect, it, vi } from 'vitest'
import type { ApprovalLike, ApprovalOutcome } from '../src/approval.ts'
import { createTools, JOB_KIND, type JobsLike, type ToolDeps } from '../src/tools.ts'
import { execution, fakeSpawn, manifest } from './fixtures.ts'

function setup(options: { outcome?: ApprovalOutcome | 'throw'; jobs?: JobsLike | undefined; noApproval?: boolean; spawnReply?: Parameters<typeof fakeSpawn>[0]; spawn?: ToolDeps['spawn']; registration?: ToolDeps['registration']; include?: string[]; exclude?: string[] } = {}) {
  const fake = fakeSpawn(options.spawnReply ?? { stdout: '{"ok":true}', code: 0 })
  const request = vi.fn(async () => {
    if (options.outcome === 'throw') throw new Error('no open turn')
    return options.outcome ?? 'allowed-once'
  })
  const approval: ApprovalLike = { request }
  const deps: ToolDeps = {
    manifest,
    syncRunner: { pythonPath: 'py', repoRoot: 'D:/repo', timeoutS: 30, maxOutputBytes: 10_000 },
    jobRunner: { pythonPath: 'py', repoRoot: 'D:/repo', timeoutS: 60, maxOutputBytes: 10_000 },
    spawn: options.spawn ?? fake.spawn,
    approval: () => (options.noApproval === true ? undefined : approval),
    jobs: () => options.jobs,
    registration: options.registration ?? 'meta',
    include: options.include ?? [],
    exclude: options.exclude ?? [],
  }
  const tools = new Map(createTools(deps).map(tool => [tool.name, tool]))
  const run = (args: unknown) => tools.get('ve_run')!.execute(args, execution())
  return { tools, run, request, ...fake }
}

describe('registration', () => {
  it('registers three meta-tools by default, none with an approved field', () => {
    const { tools } = setup()
    expect([...tools.keys()].sort()).toEqual(['ve_describe', 've_list', 've_run'])
    for (const tool of tools.values()) expect(JSON.stringify(tool.parameters)).not.toContain('approved')
  })
  it('registers one tool per capability on request, honouring include and exclude', () => {
    expect([...setup({ registration: 'per-capability' }).tools.keys()]).toHaveLength(manifest.capabilities.length)
    expect([...setup({ registration: 'per-capability', include: ['cli.create', 'cli.render'], exclude: ['cli.render'] }).tools.keys()]).toEqual(['ve_cli_create'])
  })
})

describe('include, exclude and describe', () => {
  it('fails loudly on an include or exclude name that matches no capability', () => {
    expect(() => setup({ exclude: ['cli.publsh'] })).toThrow(/names no capability/)
    expect(() => setup({ include: ['nope'] })).toThrow(/names no capability/)
  })
  it('does not describe a capability the profile excludes', async () => {
    const s = setup({ exclude: ['cli.publish'] })
    await expect(s.tools.get('ve_describe')!.execute({ id: 'cli.publish' }, execution())).rejects.toThrow(/not enabled/)
  })
  it('sets no tool-level deadline, so a slow human answer cannot time the call out', () => {
    expect(setup().tools.get('ve_run')!.timeoutMs).toBeUndefined()
  })
  it('refuses a long approved capability before asking a human when no job registry exists', async () => {
    const s = setup({ jobs: undefined })
    await expect(s.run({ id: 'cli.render' })).rejects.toThrow(/job registry/)
    expect(s.request).not.toHaveBeenCalled()
  })
})

describe('ve_list and ve_describe', () => {
  it('lists and filters without running anything', async () => {
    const { tools, calls } = setup()
    const all = await tools.get('ve_list')!.execute({}, execution()) as { total: number }
    expect(all.total).toBe(manifest.capabilities.length)
    const long = await tools.get('ve_list')!.execute({ long_running: true }, execution()) as { capabilities: { id: string }[] }
    expect(long.capabilities.map(c => c.id)).toEqual(['cli.render'])
    expect(calls).toHaveLength(0)
  })
  it('describes approval needs and refuses an unknown id', async () => {
    const { tools } = setup()
    const described = await tools.get('ve_describe')!.execute({ id: 'cli_voiceover' }, execution()) as { approval_reasons: string[] }
    expect(described.approval_reasons.length).toBeGreaterThan(0)
    await expect(tools.get('ve_describe')!.execute({ id: 'nope' }, execution())).rejects.toThrow(/unknown capability/)
  })
})

describe('ve_run without approval needs', () => {
  it('runs a local capability with no approval request and no --approved', async () => {
    const { run, request, calls } = setup()
    await expect(run({ id: 'cli.create', params: { project_id: 'p' } })).resolves.toEqual({ ok: true })
    expect(request).not.toHaveBeenCalled()
    expect(calls[0]?.args).not.toContain('--approved')
  })
  it('rejects bad arguments before anything runs', async () => {
    const { run, calls } = setup()
    await expect(run({ id: 'cli.create', params: 'x' })).rejects.toThrow(/must be an object/)
    await expect(run({})).rejects.toThrow(/"id"/)
    expect(calls).toHaveLength(0)
  })
  it('returns raw output when the runner prints no JSON object', async () => {
    const { run } = setup({ spawnReply: { stdout: 'Traceback', code: 1 } })
    await expect(run({ id: 'cli.create' })).resolves.toMatchObject({ ok: false, exit_code: 1, stdout_tail: 'Traceback' })
  })
})

describe('ve_run approval (done criterion 2)', () => {
  it.each(['rejected', 'cancelled', 'unavailable'] as const)('refuses cli.voiceover when approval is %s and never spawns', async (outcome) => {
    const { run, calls } = setup({ outcome })
    await expect(run({ id: 'cli.voiceover' })).rejects.toThrow(new RegExp(`approval ${outcome}`))
    expect(calls).toHaveLength(0)
  })
  it('refuses when the approval service throws, is missing, or the call has no agent', async () => {
    await expect(setup({ outcome: 'throw' }).run({ id: 'cli.voiceover' })).rejects.toThrow(/unavailable/)
    const none = setup({ noApproval: true })
    await expect(none.run({ id: 'cli.voiceover' })).rejects.toThrow(/unavailable/)
    expect(none.calls).toHaveLength(0)
    const s = setup()
    await expect(s.tools.get('ve_run')!.execute({ id: 'cli.voiceover' }, execution({ agent: undefined }))).rejects.toThrow(/unavailable/)
    expect(s.calls).toHaveLength(0)
  })
  it('runs with --approved only after allowed-once, and the request names the capability and parameters', async () => {
    const { run, request, calls } = setup({ outcome: 'allowed-once' })
    await run({ id: 'cli.voiceover', params: { project_id: 'p' } })
    expect(request).toHaveBeenCalledTimes(1)
    const asked = (request.mock.calls[0] as unknown as [{ reason: string; toolName: string }])[0]
    expect(asked.reason).toMatch(/cli\.voiceover/)
    expect(asked.reason).toMatch(/project_id/)
    expect(calls[0]?.args.at(-1)).toBe('--approved')
  })
  it('asks every time for an outward capability', async () => {
    const { run, request } = setup()
    await run({ id: 'cli.publish' })
    await run({ id: 'cli.publish' })
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('asks for an unclassified capability', async () => {
    const { run, request } = setup({ outcome: 'rejected' })
    await expect(run({ id: 'script.unreviewed' })).rejects.toThrow(/rejected/)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('refuses any attempt by the model to pass approved, at either level', async () => {
    const { run, request, calls } = setup()
    await expect(run({ id: 'cli.voiceover', approved: true })).rejects.toThrow(/not accepted/)
    await expect(run({ id: 'cli.voiceover', params: { approved: true } })).rejects.toThrow(/not a parameter/)
    expect(request).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)
  })
})

describe('ve_run long-running capabilities (done criterion 3)', () => {
  function fakeJobs() {
    const started: Parameters<JobsLike['start']>[0][] = []
    const jobs: JobsLike = { start: (spec) => { started.push(spec); return 'videoexplainer-abc' } }
    return { jobs, started }
  }
  it('starts a job owned by the session and returns its id without running inline', async () => {
    const { jobs, started } = fakeJobs()
    const { run, calls } = setup({ jobs })
    await expect(run({ id: 'cli.render' })).resolves.toEqual({ ok: true, started: true, job_id: 'videoexplainer-abc', capability: 'cli.render' })
    expect(started[0]).toMatchObject({ kind: JOB_KIND, owner: 'session-1', label: 'video_explainer cli.render' })
    expect(calls).toHaveLength(0)
  })
  it('streams output into the job and settles completed with the exit code', async () => {
    const { jobs, started } = fakeJobs()
    const { run, calls } = setup({ jobs, spawnReply: { stdout: '{"ok":true}', stderr: 'warn', code: 0 } })
    await run({ id: 'cli.render' })
    const appended: [string, unknown][] = []
    const hooks = started[0]!.run({ append: (t, o) => { appended.push([t, o]) }, updateProgress: () => undefined })
    await expect(hooks.done).resolves.toEqual({ status: 'completed', exitCode: 0 })
    expect(appended).toEqual([['{"ok":true}', { channel: 'stdout' }], ['warn', { channel: 'stderr' }]])
    expect(calls).toHaveLength(1)
  })
  it('kills the process when the job is cancelled', async () => {
    const a = fakeJobs()
    const s = setup({ jobs: a.jobs, spawnReply: {} })
    await s.run({ id: 'cli.render' })
    a.started[0]!.run({ append: () => undefined, updateProgress: () => undefined }).cancel('user')
    expect(s.killed.length).toBeGreaterThan(0)
  })
  it('settles failed with the reason when the process cannot start', async () => {
    const a = fakeJobs()
    const s = setup({ jobs: a.jobs, spawn: (() => { throw new Error('ENOENT python') }) as never })
    await s.run({ id: 'cli.render' })
    const hooks = a.started[0]!.run({ append: () => undefined, updateProgress: () => undefined })
    await expect(hooks.done).resolves.toMatchObject({ status: 'failed', detail: expect.stringMatching(/ENOENT/) })
  })
  it('refuses a long capability without a job registry or without an owning session', async () => {
    await expect(setup({ jobs: undefined }).run({ id: 'cli.render' })).rejects.toThrow(/job registry/)
    const { jobs, started } = fakeJobs()
    const s = setup({ jobs })
    await expect(s.tools.get('ve_run')!.execute({ id: 'cli.render' }, execution({ agent: { session: {} } }))).rejects.toThrow(/owning session/)
    expect(started).toHaveLength(0)
  })
})

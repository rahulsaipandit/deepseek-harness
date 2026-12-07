import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSkillProvider, parseFrontmatter, rewriteBody, scanSkills, SKILL_NAME, toAlias } from '../src/skills.ts'

describe('rewriteBody paths', () => {
  it('leaves a skill name inside a path alone', () => {
    const winPath = String.raw`Read skills\video_make_core\SKILL.md.`
    expect(rewriteBody(winPath, ['video_make_core'])).toBe(winPath)
    expect(rewriteBody('Read skills/video_make_core/SKILL.md, then use video_make_core.', ['video_make_core'])).toBe('Read skills/video_make_core/SKILL.md, then use video-make-core.')
  })
})

describe('toAlias and rewriteBody', () => {
  it('turns underscores into hyphens and the result is a valid dsh name', () => {
    expect(toAlias('video_make_core')).toBe('video-make-core')
    expect(SKILL_NAME.test(toAlias('asciistory_make_video'))).toBe(true)
    expect(SKILL_NAME.test('video_make_core')).toBe(false)
  })
  it('rewrites whole-word skill names only, longest first', () => {
    const out = rewriteBody('Use `video_make_core` first. video_make_core_extra stays. See video_make_core.', ['video_make_core', 'video_make_core_extra'])
    expect(out).toBe('Use `video-make-core` first. video-make-core-extra stays. See video-make-core.')
    expect(rewriteBody('xvideo_make_core', ['video_make_core'])).toBe('xvideo_make_core')
  })
  it('leaves already-valid names alone', () => {
    expect(rewriteBody('remotion-best-practices', ['remotion-best-practices'])).toBe('remotion-best-practices')
  })
})

describe('parseFrontmatter', () => {
  it('reads single-line values and ignores nested keys', () => {
    const parsed = parseFrontmatter('---\nname: a_b\ndescription: Does a thing: well\nmetadata:\n  tags: x\n---\nBody')
    expect(parsed).toEqual({ name: 'a_b', description: 'Does a thing: well', body: 'Body' })
  })
  it('reads block scalars and quoted values', () => {
    expect(parseFrontmatter('---\nname: "q_r"\ndescription: >\n  first\n  second\n---\nx')).toMatchObject({ name: 'q_r', description: 'first second' })
  })
  it('returns undefined without frontmatter', () => {
    expect(parseFrontmatter('no front')).toBeUndefined()
    expect(parseFrontmatter('---\nname: a')).toBeUndefined()
  })
})

describe('scanSkills and the provider', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 've-skills-'))
    const make = async (folder: string, text: string | undefined) => {
      await mkdir(join(dir, folder), { recursive: true })
      if (text !== undefined) await writeFile(join(dir, folder, 'SKILL.md'), text)
    }
    await make('video_make_core', '---\nname: video_make_core\ndescription: Core workflow\n---\nCore body')
    await make('neon_make_video', '---\nname: neon_make_video\ndescription: Neon style\n---\nUse the `video_make_core` skill first.')
    await make('remotion', '---\nname: remotion-best-practices\ndescription: Remotion tips\n---\nTips')
    await make('empty', undefined)
    await make('bad', '---\nname: Bad Name!\ndescription: x\n---\nx')
    await make('nofront', 'plain')
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('offers valid skills and reports every skipped folder with a reason', async () => {
    const { skills, skipped } = await scanSkills(dir)
    expect(skills.map(s => s.alias).sort()).toEqual(['neon-make-video', 'remotion-best-practices', 'video-make-core'])
    expect(Object.fromEntries(skipped.map(s => [s.folder, s.reason]))).toMatchObject({
      empty: 'no SKILL.md',
      bad: expect.stringMatching(/not kebab-case/),
      nofront: expect.stringMatching(/frontmatter/),
    })
  })
  it('lists aliases and loads a body with cross-references rewritten, without copying files', async () => {
    const provider = createSkillProvider(dir)
    const listed = await provider.list()
    expect(listed.map(c => c.name)).toContain('neon-make-video')
    expect(listed[0]).toMatchObject({ provider: 'video-explainer-skills', invocation: { modelInvocable: true, userInvocable: true } })
    const neon = listed.find(c => c.name === 'neon-make-video')!
    const def = await provider.get(neon)
    expect(def?.content).toContain('`video-make-core` skill first')
    expect(neon.resourceBase.path).toBe(join(dir, 'neon_make_video'))
  })
  it('returns undefined for a skill that has since disappeared', async () => {
    const provider = createSkillProvider(dir)
    const core = (await provider.list()).find(c => c.name === 'video-make-core')!
    await rm(join(dir, 'video_make_core'), { recursive: true })
    await expect(provider.get(core)).resolves.toBeUndefined()
  })
})

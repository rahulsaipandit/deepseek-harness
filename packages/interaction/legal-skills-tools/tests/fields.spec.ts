import { describe, expect, it } from 'vitest'
import { buildIntakeSections } from '../src/fields.ts'

const SAMPLE = `
# ---------------------------------------------------------------- the filing
planned_filing_date: null          # YYYY-MM-DD
application_type: utility          # utility | design | plant
all_disclosures_under_nda: null    # true | false — an NDA'd disclosure is not public

# --------------------------------------------------------------- inventorship
inventors:
  - name: null
    citizenship: null
`

describe('buildIntakeSections', () => {
  it('groups fields under their comment-delimited section headers', () => {
    const sections = buildIntakeSections('patent-audit', SAMPLE)
    const titles = sections.map(section => section.title)
    expect(titles).toEqual(['The Filing', 'Inventorship'])
  })

  it('infers date, select, and boolean field kinds from inline comments', () => {
    const [filing] = buildIntakeSections('patent-audit', SAMPLE)
    const byKey = Object.fromEntries(filing!.fields.map(field => [field.key, field]))
    expect(byKey.planned_filing_date?.kind).toBe('date')
    expect(byKey.application_type?.kind).toBe('select')
    expect(byKey.application_type?.options).toEqual([
      { value: 'utility', label: 'Utility' },
      { value: 'design', label: 'Design' },
      { value: 'plant', label: 'Plant' },
    ])
    expect(byKey.all_disclosures_under_nda?.kind).toBe('boolean')
  })

  it('expands a list-of-objects field into one repeating field per child key', () => {
    const sections = buildIntakeSections('patent-audit', SAMPLE)
    const inventorship = sections.find(section => section.title === 'Inventorship')!
    const keys = inventorship.fields.map(field => field.key)
    expect(keys).toEqual(['inventors.0.name', 'inventors.0.citizenship'])
    expect(inventorship.fields.every(field => field.repeat === true)).toBe(true)
  })

  it('returns no sections for a template with no top-level keys', () => {
    expect(buildIntakeSections('patent-audit', '')).toEqual([])
  })
})

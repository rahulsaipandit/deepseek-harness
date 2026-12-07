/** Composer takeover for one pending legal-intake form request. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LegalIntakeField } from '@deepseek-ai/dsh-legal-skills-tools'
import type { LegalIntakeComposerProps, PendingLegalIntake } from './contract/slots.ts'
import css from './IntakeFormView.module.css'

type FieldValues = Record<string, string>

function FieldInput({ field, value, onChange }: {
  field: LegalIntakeField
  value: string
  onChange: (key: string, value: string) => void
}) {
  if (field.kind === 'boolean') {
    return (
      <select className={css.input} value={value} onChange={(event) => { onChange(field.key, event.target.value) }}>
        <option value="">—</option>
        <option value="true">True</option>
        <option value="false">False</option>
      </select>
    )
  }
  if (field.kind === 'select' && field.options !== undefined) {
    return (
      <select className={css.input} value={value} onChange={(event) => { onChange(field.key, event.target.value) }}>
        <option value="">—</option>
        {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    )
  }
  return (
    <input
      className={css.input}
      type={field.kind === 'date' ? 'date' : 'text'}
      value={value}
      onChange={(event) => { onChange(field.key, event.target.value) }}
    />
  )
}

/** Coerce a raw string form value into the JSON shape `legal_intake_form` returns for one field kind. */
function coerce(field: LegalIntakeField, raw: string): string | boolean | undefined {
  if (raw === '') return undefined
  if (field.kind === 'boolean') return raw === 'true'
  return raw
}

/**
 * Render one pending legal-intake form and collect the human's submission.
 * @param props - selector-matched request and standard Slot props.
 * @returns The intake composer takeover.
 */
export function IntakeFormView(props: LegalIntakeComposerProps) {
  const pending = props.matched
  return <IntakeFlow key={pending.key} pending={pending} t={props.t} />
}

function IntakeFlow({ pending, t }: {
  pending: PendingLegalIntake
  t: LegalIntakeComposerProps['t']
}) {
  const [values, setValues] = useState<FieldValues>({})
  const [submitting, setSubmitting] = useState(false)

  const setField = useCallback((key: string, raw: string): void => {
    setValues(current => ({ ...current, [key]: raw }))
  }, [])

  const submit = useCallback((): void => {
    setSubmitting(true)
    const submitted: Record<string, string | boolean> = {}
    for (const section of pending.sections) {
      for (const field of section.fields) {
        const coerced = coerce(field, values[field.key] ?? '')
        if (coerced !== undefined) submitted[field.key] = coerced
      }
    }
    void pending.answer({ values: submitted }).catch(() => { setSubmitting(false) })
  }, [pending, values])

  return (
    <div className={css.root} data-legal-intake-key={pending.key}>
      <div className={css.card}>
        <div className={css.strip}><span className={css.dot} />{t('intake.waiting')} — {pending.skill}</div>
        <div className={css.disclaimer}>{t('disclaimer')}</div>
        <div className={css.body} role="group" aria-label={pending.skill}>
          {pending.sections.map(section => (
            <fieldset key={section.title} className={css.section}>
              <legend>{section.title || t('intake.section.untitled')}</legend>
              {section.fields.map(field => (
                <label key={field.key} className={css.fieldRow}>
                  <span className={css.fieldLabel}>{field.label}</span>
                  <FieldInput field={field} value={values[field.key] ?? ''} onChange={setField} />
                  {field.help !== undefined && <span className={css.fieldHelp}>{field.help}</span>}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <div className={css.actionRow}>
          <Button variant="primary" disabled={submitting} onClick={submit}>
            {submitting ? t('intake.submitting') : t('intake.submit')}
          </Button>
        </div>
      </div>
    </div>
  )
}

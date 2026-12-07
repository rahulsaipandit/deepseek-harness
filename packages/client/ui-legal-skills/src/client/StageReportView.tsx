/** Keyed `tool.call.toolview` row for `legal_run_stage`: a ranked-defect / coverage report. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LegalStageResult } from '@deepseek-ai/dsh-legal-skills-tools'
import css from './StageReportView.module.css'

type StageReportProps = ToolCallViewProps & PropsLocale<'legal-skills'>

interface Finding {
  item_id?: string
  severity?: string
  title?: string
  verdict?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parses the settled result's own JSON.stringify(value) text block back into the tool's output shape. */
function parseResult(block: ToolCallViewProps['block']): LegalStageResult | null {
  if (!('kind' in block)) return null
  for (const item of block.content) {
    if (item.type !== 'text') continue
    try {
      const parsed: unknown = JSON.parse(item.text)
      if (isRecord(parsed) && typeof parsed.skill === 'string' && typeof parsed.stage === 'string') {
        return parsed as unknown as LegalStageResult
      }
    } catch {
      // Not every settled block is this tool's own render output (e.g. an error path).
    }
  }
  return null
}

function findingsOf(json: unknown): Finding[] {
  if (!isRecord(json)) return []
  const raw = Array.isArray(json.findings) ? json.findings : []
  return raw.filter(isRecord)
}

const VERDICT_KEYS = {
  fail: 'stage.verdict.fail',
  cannot_assess: 'stage.verdict.cannot_assess',
  pass: 'stage.verdict.pass',
  not_applicable: 'stage.verdict.not_applicable',
  not_reached: 'stage.verdict.not_reached',
} as const satisfies Record<string, Parameters<StageReportProps['t']>[0]>

function verdictLabel(t: StageReportProps['t'], verdict: string): string {
  const key = VERDICT_KEYS[verdict as keyof typeof VERDICT_KEYS] as typeof VERDICT_KEYS[keyof typeof VERDICT_KEYS] | undefined
  return key === undefined ? verdict : t(key)
}

function coverageOf(json: unknown): Record<string, number> | null {
  if (!isRecord(json) || !isRecord(json.coverage)) return null
  const counts: Record<string, number> = {}
  for (const [verdict, count] of Object.entries(json.coverage)) {
    if (typeof count === 'number') counts[verdict] = count
  }
  return counts
}

export function StageReportView(props: StageReportProps) {
  const { block, t } = props
  const result = parseResult(block)
  if (result === null) return null
  const findings = findingsOf(result.json)
  const coverage = coverageOf(result.json)
  return (
    <div className={css.root}>
      <div className={css.header}>{t('stage.title')} — {result.skill} / {result.stage}</div>
      <div className={css.disclaimer}>{t('disclaimer')}</div>
      {coverage !== null && (
        <div className={css.coverageBar}>
          {Object.entries(coverage).map(([verdict, count]) => (
            <span key={verdict} className={css.coveragePill} data-verdict={verdict}>
              {verdictLabel(t, verdict)}: {count}
            </span>
          ))}
        </div>
      )}
      {findings.length > 0 && (
        <table className={css.table}>
          <tbody>
            {findings.map((finding, index) => (
              <tr key={finding.item_id ?? index} data-severity={finding.severity ?? ''}>
                <td className={css.severity}>{finding.severity ?? '—'}</td>
                <td>{finding.item_id ?? ''}</td>
                <td>{finding.title ?? ''}</td>
                <td>{finding.verdict ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {result.exitCode !== null && result.exitCode !== 0 && (
        <div className={css.exitCode}>{t('stage.exitCode')}: {result.exitCode}</div>
      )}
    </div>
  )
}

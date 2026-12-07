/** Keyed `tool.call.toolview` row for `legal_gate_status`: patent-examine / patent-workaround's gate ledger. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LegalGate, LegalGateStatus } from '@deepseek-ai/dsh-legal-skills-tools'
import css from './GateApprovalPanel.module.css'

type GateApprovalProps = ToolCallViewProps & PropsLocale<'legal-skills'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isGate(value: unknown): value is LegalGate {
  return isRecord(value) && typeof value.name === 'string' && typeof value.status === 'string'
}

function parseResult(block: ToolCallViewProps['block']): LegalGateStatus | null {
  if (!('kind' in block)) return null
  for (const item of block.content) {
    if (item.type !== 'text') continue
    try {
      const parsed: unknown = JSON.parse(item.text)
      if (isRecord(parsed) && typeof parsed.skill === 'string' && Array.isArray(parsed.gates) && parsed.gates.every(isGate)) {
        return parsed as unknown as LegalGateStatus
      }
    } catch {
      // Not every settled block is this tool's own render output (e.g. an error path).
    }
  }
  return null
}

function gateLabel(t: GateApprovalProps['t'], status: LegalGate['status']): string {
  if (status === 'cleared') return t('gate.cleared')
  if (status === 'blocked') return t('gate.blocked')
  return t('gate.open')
}

export function GateApprovalPanel(props: GateApprovalProps) {
  const { block, t } = props
  const result = parseResult(block)
  if (result === null) return null
  return (
    <div className={css.root}>
      <div className={css.header}>{t('gate.title')} — {result.skill}</div>
      <div className={css.disclaimer}>{t('disclaimer')}</div>
      <ul className={css.list}>
        {result.gates.map(gate => (
          <li key={gate.name} className={css.row} data-status={gate.status}>
            <span className={css.dot} data-status={gate.status} />
            <span className={css.name}>{gate.name}</span>
            <span className={css.status}>{gateLabel(t, gate.status)}</span>
            {gate.evidence !== undefined && <span className={css.evidence}>{gate.evidence}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

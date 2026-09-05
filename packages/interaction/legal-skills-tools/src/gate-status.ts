/**
 * Reads the current gate ledger for the two skills with a state-locked adversarial cycle:
 * `patent-examine`'s `cycle_state.py status` (two-examiner hash agreement) and
 * `patent-workaround`'s `coverage_state.py status` (8-gate integration adjudication). `patent-audit`
 * has no separate gate ledger — its blocking items surface through `legal_run_stage`'s coverage
 * report instead.
 *
 * @module @deepseek-ai/dsh-legal-skills-tools/gate-status
 */

import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SubprocessCollect } from '@deepseek-ai/dsh-subprocess'

export type LegalGatedSkillName = 'patent-examine' | 'patent-workaround'

export interface GateStatusArgs {
  skill: LegalGatedSkillName
  skillRoot: string
  runDir: string
  cwd: string
  signal: AbortSignal | undefined
}

export interface LegalGate {
  name: string
  status: 'open' | 'cleared' | 'blocked'
  evidence?: string
}

export interface LegalGateStatus {
  skill: LegalGatedSkillName
  cleared: boolean
  gates: LegalGate[]
  raw: JsonValue
}

const SCRIPT_BY_SKILL: Record<LegalGatedSkillName, string> = {
  'patent-examine': 'scripts/cycle_state.py',
  'patent-workaround': 'scripts/coverage_state.py',
}

function collect(): SubprocessCollect {
  return { maxBytes: 4_000_000 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalizes the two scripts' differently-shaped `status` output into one gate list: `cycle_state.py`
 * reports promotion/clearance counts per version, `coverage_state.py` reports named
 * `GATE_*` headers. Both keep the raw parsed JSON alongside so a UI or model can drill into
 * whichever shape the source skill actually produced.
 */
function stringify(value: unknown, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}

function normalize(skill: LegalGatedSkillName, raw: unknown): LegalGate[] {
  if (!isRecord(raw)) return []
  if (skill === 'patent-examine') {
    const versions = Array.isArray(raw.versions) ? raw.versions : []
    return versions.filter(isRecord).map(version => ({
      name: stringify(version.id, 'version'),
      status: version.promoted === true ? 'cleared' : 'open',
      evidence: `packet_sha256=${stringify(version.packet_sha256, '')} events=${stringify(version.event_count, '0')}`,
    }))
  }
  const gates = isRecord(raw.gates) ? raw.gates : {}
  return Object.entries(gates).map(([name, value]) => ({
    name,
    status: value === true ? 'cleared' : value === false ? 'open' : 'blocked',
  }))
}

/** Runs `<script> status --run-dir <runDir>` and returns the normalized gate ledger. */
export async function readGateStatus(ctx: Context, args: GateStatusArgs): Promise<LegalGateStatus> {
  const script = path.join(args.skillRoot, SCRIPT_BY_SKILL[args.skill])
  const handle = ctx.subprocess.spawn({
    argv: ['python3', script, 'status', '--run-dir', args.runDir],
    cwd: args.cwd,
    stdio: { stdin: 'ignore', stdout: collect(), stderr: collect() },
    graceMs: 5000,
    signal: args.signal,
  })
  const outcome = await handle.done
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  if (outcome.exitCode !== 0) {
    throw new Error(`${SCRIPT_BY_SKILL[args.skill]} status exited ${String(outcome.exitCode)}: ${stderr || stdout}`)
  }
  const raw = JSON.parse(stdout.trim()) as JsonValue
  const gates = normalize(args.skill, raw)
  return { skill: args.skill, cleared: gates.length > 0 && gates.every(gate => gate.status === 'cleared'), gates, raw }
}

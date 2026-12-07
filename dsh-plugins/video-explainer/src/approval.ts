/**
 * Human approval for capabilities that spend money, leave the machine, or publish. Fails closed: only
 * `allowed-once` lets a call run, and a call with no agent, no answerer or no open turn does not.
 * @module
 */

import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Capability } from './manifest.ts'

/** The closed outcome set of `ctx.approval.request`. */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** The part of `ctx.approval` this adapter uses. */
export interface ApprovalLike {
  request(req: {
    readonly agent: NonNullable<ToolExecution['agent']>
    readonly toolName: string
    readonly callId: ToolExecution['callId']
    readonly reason: string
    readonly signal: AbortSignal
  }): Promise<ApprovalOutcome>
}

/**
 * The text a human reads before answering. Names the capability, its flags and its parameters.
 * @param cap - the capability about to run.
 * @param params - the exact parameters of this call.
 * @param reasons - why approval is required (from `approvalReasons`).
 */
export function approvalReason(cap: Capability, params: Record<string, unknown>, reasons: readonly string[]): string {
  const shown = JSON.stringify(params)
  const clipped = shown.length > 600 ? `${shown.slice(0, 600)}... (clipped)` : shown
  return `Run video_explainer capability ${cap.id} (${cap.summary}). Approval needed because ${reasons.join('; ')}. Parameters: ${clipped}`
}

/**
 * Ask for approval of one exact call.
 * @param approval - `ctx.approval`, or `undefined` when no approval service is mounted.
 * @param exec - the tool execution; its agent receives the request.
 * @param cap - the capability.
 * @param params - the exact parameters.
 * @param reasons - why approval is required.
 * @returns the outcome; `unavailable` when the request cannot even be made.
 */
export async function requestApproval(
  approval: ApprovalLike | undefined,
  exec: ToolExecution,
  cap: Capability,
  params: Record<string, unknown>,
  reasons: readonly string[],
): Promise<ApprovalOutcome> {
  if (approval === undefined || exec.agent === undefined) return 'unavailable'
  try {
    return await approval.request({
      agent: exec.agent,
      toolName: exec.name,
      callId: exec.callId,
      reason: approvalReason(cap, params, reasons),
      signal: exec.signal,
    })
  } catch {
    // A throwing answerer or a request outside an open turn is not a yes.
    return 'unavailable'
  }
}

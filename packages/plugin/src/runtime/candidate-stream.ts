import type { MemoryDecision } from '../memory/decision-engine.js'
import { CANDIDATE_LIMITS, parseCandidates, type ParseResult, type UntrustedCandidate } from '../memory/candidate-parser.js'
import type { TaskEvidence, TrustedInput } from '../memory/task-evidence.js'

export type DispatchError = 'ROUTE_REFUSED' | 'ROUTE_CHANGED' | 'CANCELLED' | 'TIMEOUT' | 'TRANSPORT_ERROR'
type StreamError = DispatchError | 'MISSING_FINISH' | 'DUPLICATE_FINISH' | 'AFTER_FINISH'
  | 'MAX_TOKENS' | 'INVALID_FINISH' | 'INVALID_BLOCK' | 'STREAM_LIMIT' | 'PROVIDER_ERROR'
type Outcome = ParseResult | { readonly ok: false; readonly code: StreamError }

/** Only the Host adapter supplies dispatch identity, cancellation and route checks. */
export interface CandidateStream {
  readonly taskId: string
  readonly signal: AbortSignal
  readonly chunks: AsyncIterable<unknown>
  current(): boolean
}

/** Separate from the legacy, trusted MVP-2 fixture. No return path to submitCandidate. */
export interface CandidateSource {
  open(input: TrustedInput, taskId: string, signal: AbortSignal): Promise<CandidateStream | { error: DispatchError }>
  report(taskId: string, result: Outcome, decisions?: readonly MemoryDecision[]): void
}

const fail = (code: StreamError): Outcome => ({ ok: false, code })
function interrupted(stream: CandidateStream): Outcome | undefined {
  const reason = stream.signal.reason
  if (stream.signal.aborted) {
    return fail(reason === 'TIMEOUT' || reason === 'ROUTE_CHANGED' ? reason : 'CANCELLED')
  }
  if (!stream.current()) return fail('ROUTE_CHANGED')
}

/** Accept one text block with one explicit final stop. No assembler default finish. */
async function read(stream: CandidateStream, task: TaskEvidence): Promise<Outcome> {
  if (stream.taskId !== task.taskId) return { ok: false, code: 'TASK_MISMATCH' }
  let text = ''
  let finished = false
  let count = 0
  for await (const chunk of stream.chunks) {
    const stop = interrupted(stream)
    if (stop) return stop
    if (++count > CANDIDATE_LIMITS.response + 1) return fail('STREAM_LIMIT')
    if (!chunk || typeof chunk !== 'object' || !('type' in chunk)) return fail('INVALID_BLOCK')
    if (finished) return fail(chunk.type === 'finish' ? 'DUPLICATE_FINISH' : 'AFTER_FINISH')
    if (chunk.type === 'finish') {
      const reason = 'reason' in chunk && chunk.reason
      if (!reason || typeof reason !== 'object' || !('kind' in reason)) return fail('INVALID_FINISH')
      if (reason.kind === 'max-tokens') return fail('MAX_TOKENS')
      if (reason.kind === 'error') return fail('PROVIDER_ERROR')
      if (reason.kind !== 'stop') return fail('INVALID_FINISH')
      finished = true
    } else {
      if (chunk.type !== 'text-delta' || !('index' in chunk) || chunk.index !== 0 ||
        !('text' in chunk) || typeof chunk.text !== 'string') return fail('INVALID_BLOCK')
      if (text.length + chunk.text.length > CANDIDATE_LIMITS.response) return fail('STREAM_LIMIT')
      text += chunk.text
    }
  }
  if (!finished) return fail('MISSING_FINISH')
  return interrupted(stream) ?? parseCandidates(text, stream.taskId, task)
}

export async function inspectCandidates(source: CandidateSource, input: TrustedInput, task: TaskEvidence,
  signal: AbortSignal, decide?: (candidates: readonly UntrustedCandidate[], current: () => boolean) =>
    Promise<readonly MemoryDecision[]>): Promise<void> {
  let decisions: readonly MemoryDecision[] | undefined
  let stream: CandidateStream | undefined
  let outcome: Outcome
  let abort: (() => void) | undefined
  try {
    const response = await source.open(input, task.taskId, signal)
    if (signal.aborted || task.status !== 'active') return
    if ('error' in response) {
      outcome = fail(response.error)
    } else {
      stream = response
      const cancelled = new Promise<Outcome>(resolve => {
        abort = () => resolve(fail('CANCELLED'))
        response.signal.addEventListener('abort', abort, { once: true })
      })
      outcome = interrupted(response) ?? await Promise.race([read(response, task), cancelled])
      // The route or grant can change between the last chunk and delivery.
      outcome = interrupted(response) ?? outcome
      if (outcome.ok && decide && !signal.aborted && task.status === 'active') {
        // Keep the route lease live through the synchronous repository commit check.
        decisions = await decide(outcome.candidates, () => !interrupted(response))
      }
    }
  } catch {
    outcome = fail('TRANSPORT_ERROR')
  } finally {
    if (stream && abort) stream.signal.removeEventListener('abort', abort)
  }
  if (!signal.aborted && task.status === 'active') source.report(task.taskId, outcome, decisions)
}

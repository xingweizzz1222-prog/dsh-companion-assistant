import { CANDIDATE_LIMITS, parseCandidates, repeatedKey, type ParseError, type UntrustedCandidate } from '../memory/candidate-parser.js'
import { normalize } from '../memory/evidence-engine.js'
import { TaskEvidence } from '../memory/task-evidence.js'

export const PROTOCOL_VERSION = '1'
export const SPEECH_ACTS = ['self_assertion', 'preference', 'temporary_request', 'quoted', 'third_party',
  'negation', 'hypothetical', 'joke', 'question', 'unclear'] as const
export const TEMPORAL_SCOPES = ['stable', 'temporary', 'unknown'] as const
export const SEMANTIC_LIMITS = Object.freeze({ ...CANDIDATE_LIMITS, quote: 500, chunks: 4096 })
export type SpeechAct = typeof SPEECH_ACTS[number]
export type TemporalScope = typeof TEMPORAL_SCOPES[number]
export interface SemanticCandidate extends UntrustedCandidate {
  readonly protocol_version: '1'
  readonly suggestion: UntrustedCandidate['suggestion'] & Readonly<{
    speech_act: SpeechAct
    temporal_scope: TemporalScope
    support_quote: string
  }>
}
export type SemanticError = ParseError | 'VERSION' | 'INVALID_SPEECH_ACT' | 'INVALID_TEMPORAL_SCOPE'
  | 'INVALID_QUOTE' | 'QUOTE_NOT_FOUND' | 'MISSING_FINISH' | 'MAX_TOKENS' | 'INVALID_FINISH'
  | 'DUPLICATE_FINISH' | 'AFTER_FINISH' | 'INVALID_BLOCK' | 'STREAM_LIMIT'
export type SemanticResponse =
  | { readonly ok: false; readonly code: SemanticError }
  | { readonly ok: true; readonly candidates: readonly SemanticCandidate[] }
const fail = (code: SemanticError): SemanticResponse => ({ ok: false, code })
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const fields = ['content', 'kind', 'category', 'evidence_refs', 'reason', 'support_quote', 'speech_act', 'temporal_scope']

function decode(raw: string, taskId: string, task: TaskEvidence): SemanticResponse {
  let root: unknown
  try {
    root = JSON.parse(raw)
    if (repeatedKey(raw)) return fail('DUPLICATE_KEY')
  } catch { return fail('INVALID_JSON') }
  if (!object(root)) return fail('INVALID_ROOT')
  if (Object.keys(root).some(k => k !== 'protocol_version' && k !== 'candidates')) return fail('UNEXPECTED_FIELD')
  if (root.protocol_version !== PROTOCOL_VERSION) return fail('VERSION')
  if (!Object.hasOwn(root, 'candidates')) return fail('MISSING_FIELD')
  if (!Array.isArray(root.candidates)) return fail('INVALID_TYPE')
  if (root.candidates.length > SEMANTIC_LIMITS.candidates) return fail('TOO_MANY_CANDIDATES')

  const output: SemanticCandidate[] = []
  const seen = new Set<string>()
  for (const item of root.candidates) {
    if (!object(item)) return fail('INVALID_CANDIDATE')
    if (Object.keys(item).some(k => !fields.includes(k))) return fail('UNEXPECTED_FIELD')
    if (fields.some(k => !Object.hasOwn(item, k))) return fail('MISSING_FIELD')
    const { speech_act, temporal_scope, support_quote, ...base } = item
    const act = SPEECH_ACTS.find(x => x === speech_act)
    const scope = TEMPORAL_SCOPES.find(x => x === temporal_scope)
    if (!act) return fail('INVALID_SPEECH_ACT')
    if (!scope) return fail('INVALID_TEMPORAL_SCOPE')
    if (typeof support_quote !== 'string' || !support_quote.trim() || support_quote.length > SEMANTIC_LIMITS.quote
      || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(support_quote)) return fail('INVALID_QUOTE')

    // Validate the old five fields without exposing the legacy parser's decision-bound object.
    const baseResult = parseCandidates(JSON.stringify({ candidates: [base] }), taskId, task)
    if (!baseResult.ok) return baseResult
    const candidate = baseResult.candidates[0]
    if (!candidate.evidence.every(e => task.hasQuote(taskId, e.ref, support_quote))) return fail('QUOTE_NOT_FOUND')
    const { content, kind, category } = candidate.suggestion
    const key = JSON.stringify([normalize(content), kind, category])
    if (seen.has(key)) continue
    seen.add(key)
    output.push(Object.freeze({
      ...candidate, protocol_version: PROTOCOL_VERSION,
      suggestion: Object.freeze({ ...candidate.suggestion, support_quote, speech_act: act, temporal_scope: scope }),
    }))
  }
  return { ok: true, candidates: Object.freeze(output) }
}

/** Consume raw Host chunks. Never treat a parseable prefix or a synthesized finish as complete. */
export function parseSemanticResponse(chunks: Iterable<unknown>, taskId: string, task: TaskEvidence): SemanticResponse {
  if (!(task instanceof TaskEvidence) || taskId !== task.taskId) return fail('TASK_MISMATCH')
  let raw = '', finished = false, count = 0
  try {
    for (const block of chunks) {
      if (++count > SEMANTIC_LIMITS.chunks) return fail('STREAM_LIMIT')
      if (!object(block)) return fail('INVALID_BLOCK')
      if (finished) return fail(block.type === 'finish' ? 'DUPLICATE_FINISH' : 'AFTER_FINISH')
      if (block.type === 'finish') {
        if (!object(block.reason)) return fail('INVALID_FINISH')
        if (block.reason.kind === 'max-tokens') return fail('MAX_TOKENS')
        if (block.reason.kind !== 'stop') return fail('INVALID_FINISH')
        finished = true
      } else {
        if (block.type !== 'text-delta' || block.index !== 0 || typeof block.text !== 'string') return fail('INVALID_BLOCK')
        if (raw.length + block.text.length > SEMANTIC_LIMITS.response) return fail('RESPONSE_TOO_LONG')
        raw += block.text
      }
    }
  } catch { return fail('INVALID_BLOCK') }
  if (task.status !== 'active') return fail(task.status === 'closed' ? 'TASK_CLOSED' : 'TASK_CANCELLED')
  if (!finished) return fail('MISSING_FINISH')
  return decode(raw, taskId, task)
}

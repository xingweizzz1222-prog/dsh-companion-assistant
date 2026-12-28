import { MEMORY_CATEGORIES, MEMORY_KINDS, type MemoryCategory, type MemoryKind } from './model.js'
import { MAX_CONTENT_LENGTH, MAX_REASON_LENGTH, normalize } from './evidence-engine.js'
import { MAX_TASK_REFS, TaskEvidence, type InputSource, type TrustedInput } from './task-evidence.js'

/** Lengths use the same UTF-16 units as Memory Core, before trimming. */
export const CANDIDATE_LIMITS = Object.freeze({
  response: 32_768, candidates: 5, references: MAX_TASK_REFS,
  content: MAX_CONTENT_LENGTH, reason: MAX_REASON_LENGTH,
})

/** Intentionally not assignable to MemoryInput. A reference proves provenance only. */
export interface UntrustedCandidate {
  readonly trust: 'untrusted'
  readonly taskId: string
  readonly suggestion: Readonly<{ content: string; kind: MemoryKind; category: MemoryCategory; reason: string }>
  readonly evidence: readonly Readonly<{ ref: string; source: InputSource }>[]
}

// Only a complete, successfully parsed response creates bindings. Copies lose them.
const parsed = new WeakMap<UntrustedCandidate, {task:TaskEvidence; speechAct?:string}>()
export function semanticAct(candidate: UntrustedCandidate) { return parsed.get(candidate)?.speechAct }
export function isParsedFor(candidate: UntrustedCandidate, task: TaskEvidence, input: TrustedInput): boolean {
  return parsed.get(candidate)?.task === task && task.isCurrent(input)
    && candidate.evidence.every(({ ref, source }) => task.resolve(candidate.taskId, ref) === source)
}

export type ParseError =
  | 'INVALID_JSON' | 'RESPONSE_TOO_LONG' | 'DUPLICATE_KEY' | 'INVALID_ROOT' | 'INVALID_CANDIDATE'
  | 'MISSING_FIELD' | 'UNEXPECTED_FIELD' | 'INVALID_TYPE' | 'INVALID_TEXT' | 'CONTENT_TOO_LONG'
  | 'REASON_TOO_LONG' | 'INVALID_KIND' | 'INVALID_CATEGORY' | 'TOO_MANY_CANDIDATES'
  | 'TOO_MANY_REFS' | 'MISSING_CURRENT_REF' | 'DUPLICATE_REF' | 'UNKNOWN_REF'
  | 'TASK_MISMATCH' | 'TASK_CLOSED' | 'TASK_CANCELLED'

export type ParseResult =
  | { readonly ok: false; readonly code: ParseError }
  | { readonly ok: true; readonly candidates: readonly UntrustedCandidate[] }

type Fields = Record<string, unknown>
const isObject = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)
const fields = ['content', 'kind', 'category', 'evidence_refs', 'reason']
const reject = (code: ParseError): ParseResult => ({ ok: false, code })
const invalidText = (text: string) => !text.trim() || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(text)

// JSON.parse keeps the last duplicate key. On *valid* JSON, scan only strings
// and object boundaries, decoding escaped keys so aliases cannot hide a field.
export function repeatedKey(raw: string): boolean {
  const stack: Set<string>[] = []
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gu)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const names = stack[stack.length - 1]
      const name: string = JSON.parse(token.slice(0, -1))
      if (names.has(name)) return true
      names.add(name)
    }
  }
  return false
}

/** Bind the response to the Host's dispatch ID, never to an ID from JSON.
 * No partial results or raw text in errors. Empty arrays are a valid "nothing found". */
export function parseCandidates(raw: string, taskId: string, task: TaskEvidence,
  verifiedActs?:readonly string[]): ParseResult {
  if (!(task instanceof TaskEvidence) || taskId !== task.taskId) return reject('TASK_MISMATCH')
  if (task.status === 'cancelled') return reject('TASK_CANCELLED')
  if (task.status === 'closed') return reject('TASK_CLOSED')
  if (typeof raw !== 'string') return reject('INVALID_TYPE')
  if (raw.length > CANDIDATE_LIMITS.response) return reject('RESPONSE_TOO_LONG')
  let root: unknown
  try {
    root = JSON.parse(raw)
    if (repeatedKey(raw)) return reject('DUPLICATE_KEY')
  } catch { return reject('INVALID_JSON') }
  if (!isObject(root)) return reject('INVALID_ROOT')
  if (Object.keys(root).some(key => key !== 'candidates')) return reject('UNEXPECTED_FIELD')
  if (!Object.hasOwn(root, 'candidates')) return reject('MISSING_FIELD')
  if (!Array.isArray(root.candidates)) return reject('INVALID_TYPE')
  if (root.candidates.length > CANDIDATE_LIMITS.candidates) return reject('TOO_MANY_CANDIDATES')

  const result: UntrustedCandidate[] = []
  const seen = new Set<string>()
  for (const item of root.candidates) {
    if (!isObject(item)) return reject('INVALID_CANDIDATE')
    if (Object.keys(item).some(key => !fields.includes(key))) return reject('UNEXPECTED_FIELD')
    if (fields.some(key => !Object.hasOwn(item, key))) return reject('MISSING_FIELD')
    const { content, kind, category, evidence_refs: refs, reason } = item
    if (typeof content !== 'string' || typeof kind !== 'string' || typeof category !== 'string'
      || typeof reason !== 'string' || !Array.isArray(refs)) return reject('INVALID_TYPE')
    if (content.length > CANDIDATE_LIMITS.content) return reject('CONTENT_TOO_LONG')
    if (reason.length > CANDIDATE_LIMITS.reason) return reject('REASON_TOO_LONG')
    if (invalidText(content) || invalidText(reason)) return reject('INVALID_TEXT')
    const proposedKind = MEMORY_KINDS.find(value => value === kind)
    const proposedCategory = MEMORY_CATEGORIES.find(value => value === category)
    if (!proposedKind) return reject('INVALID_KIND')
    if (!proposedCategory) return reject('INVALID_CATEGORY')
    if (refs.length > CANDIDATE_LIMITS.references) return reject('TOO_MANY_REFS')
    const evidence = []
    const used = new Set<string>()
    for (const ref of refs) {
      if (typeof ref !== 'string') return reject('INVALID_TYPE')
      if (used.has(ref)) return reject('DUPLICATE_REF')
      const source = task.resolve(taskId, ref)
      if (!source) return reject('UNKNOWN_REF')
      used.add(ref)
      evidence.push(Object.freeze({ ref, source }))
    }
    if (!used.has('E1')) return reject('MISSING_CURRENT_REF')

    // Validate even duplicates. Never accumulate extra evidence by merging model suggestions.
    const key = JSON.stringify([proposedKind, proposedCategory, normalize(content)])
    if (seen.has(key)) continue
    seen.add(key)
    result.push(Object.freeze({
      trust: 'untrusted' as const, taskId,
      suggestion: Object.freeze({ content: content.trim(), kind: proposedKind, category: proposedCategory, reason: reason.trim() }),
      evidence: Object.freeze(evidence),
    }))
  }
  // Only the v1 bridge supplies this metadata after checking every quote, act and scope.
  // Bind to the deduplicated parser output. A legacy payload cannot opt in via a JSON field.
  if (verifiedActs && verifiedActs.length!==result.length) return reject('INVALID_CANDIDATE')
  result.forEach((item,index)=>parsed.set(item,{task,speechAct:verifiedActs?.[index]}))
  return { ok: true, candidates: Object.freeze(result) }
}

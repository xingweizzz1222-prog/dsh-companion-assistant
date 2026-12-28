import { MEMORY_CATEGORIES } from './model.js'
import type { CandidateStatus, EvidenceOrigin, MemoryCandidate, MemoryEvidence, MemoryInput, MemoryState } from './model.js'

export const MAX_CONTENT_LENGTH = 500
export const MAX_TOPIC_LENGTH = 120
export const MAX_IDENTIFIER_LENGTH = 160
export const MAX_REASON_LENGTH = 160
export const MAX_EVIDENCE_PER_CANDIDATE = 32

function text(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string') throw new TypeError(`${field} must be a string`)
  const result = value.trim()
  if (!result || result.length > maximum) throw new RangeError(`${field} must be 1..${maximum} characters`)
  return result
}

/** Normalization is for exact deduplication only, not semantic equivalence. */
export function normalize(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function validateInput(input: MemoryInput): MemoryInput {
  if (!input || typeof input !== 'object') throw new TypeError('memory input is required')
  if (!MEMORY_CATEGORIES.includes(input.category)) throw new TypeError('invalid memory category')
  const topicKey = normalize(text(input.topicKey, 'topicKey', MAX_TOPIC_LENGTH))
  if (!topicKey || topicKey.length > MAX_TOPIC_LENGTH) throw new RangeError(`normalized topicKey must be 1..${MAX_TOPIC_LENGTH} characters`)
  return {
    content: text(input.content, 'content', MAX_CONTENT_LENGTH),
    category: input.category,
    topicKey,
  }
}

export function validateRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError('revision must be a positive integer')
}

export function validateId(id: string): string {
  return text(id, 'id', MAX_IDENTIFIER_LENGTH)
}

/** Origin metadata comes from the trusted adapter, not the extraction candidate. */
export function evidenceFromOrigin(origin: EvidenceOrigin): MemoryEvidence {
  if (!origin || typeof origin !== 'object') throw new TypeError('evidence origin is required')
  if (origin.role !== 'user') throw new TypeError('only user input is evidence')
  if (typeof origin.independenceConfirmed !== 'boolean') throw new TypeError('independence assessment is required')
  const eventId = text(origin.eventId, 'eventId', MAX_IDENTIFIER_LENGTH)
  const sessionId = text(origin.sessionId, 'sessionId', MAX_IDENTIFIER_LENGTH)
  const group = origin.independenceGroup === undefined ? undefined : text(origin.independenceGroup, 'independenceGroup', MAX_IDENTIFIER_LENGTH)
  if (origin.independenceConfirmed && !group) throw new TypeError('confirmed evidence requires an independence group')
  if (typeof origin.occurredAt !== 'string' || !Number.isFinite(Date.parse(origin.occurredAt))) throw new TypeError('invalid evidence time')
  return {
    source: 'user-input', eventId, sessionId, occurredAt: new Date(origin.occurredAt).toISOString(),
    independenceGroup: group, independenceConfirmed: origin.independenceConfirmed,
    reason: origin.reason === undefined ? '用户输入支持该行为观察' : text(origin.reason, 'reason', MAX_REASON_LENGTH),
  }
}

export function manualEvidence(now: string, correction = false): MemoryEvidence {
  return { source: 'manual-request', occurredAt: now, reason: correction ? '用户明确更正记忆' : '用户明确要求记住' }
}

export function sameClaim(a: MemoryInput, b: MemoryInput): boolean {
  return sameTopic(a, b) && normalize(a.content) === normalize(b.content)
}

export function sameTopic(a: Pick<MemoryInput, 'category' | 'topicKey'>, b: Pick<MemoryInput, 'category' | 'topicKey'>): boolean {
  return a.category === b.category && a.topicKey === b.topicKey
}

export function addEvidence(candidate: MemoryCandidate, evidence: MemoryEvidence): 'added' | 'duplicate' | 'limit' {
  // A stable event ID must identify the original user input across retries/replays.
  if (candidate.evidence.some(item => item.eventId === evidence.eventId)) return 'duplicate'
  if (candidate.evidence.length >= MAX_EVIDENCE_PER_CANDIDATE) return 'limit'
  candidate.evidence.push(evidence)
  return 'added'
}

export function independentEvidenceCount(candidate: Pick<MemoryCandidate,'evidence'>): number {
  return new Set(candidate.evidence
    .filter(item => item.independenceConfirmed && item.independenceGroup)
    .map(item => item.independenceGroup)).size
}

/** Different wording in one topic is unresolved; the engine never overwrites it. */
export function candidateStatus(state: MemoryState, candidate: MemoryCandidate): CandidateStatus {
  const conflicts = [...state.records, ...state.candidates].some(item =>
    item.id !== candidate.id && sameTopic(item, candidate) && !sameClaim(item, candidate))
  return conflicts ? 'conflict' : 'pending'
}

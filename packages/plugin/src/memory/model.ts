export const MEMORY_CATEGORIES = [
  'background', 'interests', 'communication', 'learning', 'habits', 'goals', 'views',
] as const

export type MemoryCategory = typeof MEMORY_CATEGORIES[number]
export const MEMORY_KINDS = ['explicit', 'observation'] as const
export type MemoryKind = typeof MEMORY_KINDS[number]

/** Evidence contains identifiers and an explanation, never a copied conversation by default. */
export interface MemoryEvidence {
  source: 'manual-request' | 'user-input'
  occurredAt: string
  reason: string
  eventId?: string
  sourceRpcId?: string
  taskId?: string
  sessionId?: string
  independenceGroup?: string
  independenceConfirmed?: boolean
}

export interface MemoryRecord {
  id: string
  content: string
  category: MemoryCategory
  topicKey: string
  kind: MemoryKind
  status: 'active' | 'conflicted'
  evidence: MemoryEvidence[]
  createdAt: string
  updatedAt: string
  revision: number
}

export interface MemoryCandidate {
  origin?: 'automatic'
  id: string
  content: string
  category: MemoryCategory
  topicKey: string
  evidence: MemoryEvidence[]
  createdAt: string
  updatedAt: string
}

export interface MemoryInput {
  content: string
  category: MemoryCategory
  /** A locally assigned topic groups possible conflicts; it is not semantic proof. */
  topicKey: string
}

/** Supplied by a trusted input adapter/local assessment, not by model output. */
export interface EvidenceOrigin {
  role: 'user' | 'assistant' | 'tool'
  inputKind: 'direct-user' | 'plugin-context' | 'unknown'
  eventId: string
  sessionId: string
  occurredAt: string
  independenceGroup?: string
  independenceConfirmed: boolean
  sensitivity: 'non-sensitive' | 'sensitive' | 'unknown'
  /** Trusted local assessment of whether this input supports this candidate. */
  supportAssessment: 'supported' | 'unsupported' | 'unknown'
  /** Optional concise explanation from the trusted local assessment, not raw chat. */
  reason?: string
}

/** Capture before extraction starts; never refresh a ticket for a retry. */
export interface ExtractionTicket {
  storeId: string
  generation: number
}

export interface MemoryState {
  storeId: string
  generation: number
  records: MemoryRecord[]
  candidates: MemoryCandidate[]
}

export interface ProfileEntry {
  memoryId: string
  revision: number
  content: string
  scenes?: number
}

export type UserProfile = Record<MemoryCategory, ProfileEntry[]>

export type CandidateStatus = 'pending' | 'conflict'
export interface CandidateView extends MemoryCandidate { status: CandidateStatus }

export type CandidateResult =
  | { status: 'pending' | 'conflict'; candidate: CandidateView }
  | { status: 'created' | 'duplicate'; memory: MemoryRecord }
  | { status: 'rejected'; reason: 'non-user-source' | 'untrusted-origin' | 'sensitive-or-unknown' | 'unsupported-or-unknown' | 'evidence-limit' }
  | { status: 'stale-ticket' | 'cancelled' }

export type ExplicitResult = { status: 'created' | 'duplicate' | 'upgraded'; memory: MemoryRecord }
export type UpdateResult =
  | { status: 'updated' | 'unchanged'; memory: MemoryRecord }
  | { status: 'not-found' | 'revision-conflict' | 'duplicate' }
export type DeleteResult = { status: 'deleted' | 'not-found' | 'revision-conflict' }

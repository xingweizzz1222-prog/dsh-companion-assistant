import { isParsedFor, type UntrustedCandidate } from './candidate-parser.js'
import { evaluateEvidence, type Assessment, type Classification } from './evidence-evaluator.js'
import { resolveConflict } from './conflict-resolver.js'
import { sameTopic, sameClaim, independentEvidenceCount, MAX_EVIDENCE_PER_CANDIDATE } from './evidence-engine.js'
import type { EvidenceLedger } from './evidence-ledger.js'
import type { ExtractionTicket, MemoryRecord, MemoryState } from './model.js'
import type { TaskEvidence, TrustedInput } from './task-evidence.js'

export interface DecisionTask {
  readonly ticket: ExtractionTicket
  readonly input: TrustedInput
  readonly task: TaskEvidence
  readonly candidates: readonly UntrustedCandidate[]
  readonly current: () => boolean
}
export interface MemoryDecision {
  code: Exclude<Assessment['code'], 'SUPPORTED'> | 'INVALID_EVIDENCE' | 'STALE' | 'EXPIRED' | 'DUPLICATE_EVENT'
    | 'SAME_SCENE' | 'PENDING' | 'CONFLICT' | 'DUPLICATE' | 'CREATED' | 'UPDATED' | 'COMMIT_FAILED'
  classification?: Classification
  memoryId?: string
  revision?: number
  groups?: number
}

/** Called only inside the service transaction. E2+ are context, never additional votes.
 * Across tasks only the ledger's independently checked E1 observations count. */
export function decide(state: MemoryState, job: DecisionTask, ledger: EvidenceLedger, time: number): MemoryDecision[] {
  const { input, task, candidates, ticket } = job
  const { source } = input
  const refuse = (code: MemoryDecision['code']) => candidates.map(() => ({ code }))
  if (ticket.storeId !== state.storeId || ticket.generation !== state.generation
    || task.status !== 'active' || !job.current()) return refuse('STALE')
  if (!candidates.every(c => isParsedFor(c, task, input))) return refuse('INVALID_EVIDENCE')
  if (!Number.isFinite(source.receivedAt) || time < source.receivedAt || time - source.receivedAt >= ledger.ttlMs)
    return refuse('EXPIRED')
  const now = new Date(time).toISOString()
  ledger.prune(state, time)
  // Replay is an event-level property. Within this transaction, independent claims
  // may share E1, but two candidates cannot give the same topic two votes.
  if (ledger.seen(state, source, task.taskId)) return refuse('DUPLICATE_EVENT')
  const assessments=candidates.map(candidate=>evaluateEvidence(input.text,candidate))
  const voted=new Set<string>()
  return assessments.map((support): MemoryDecision => {
    if (support.code !== 'SUPPORTED') return support
    const { classification, claim } = support
    if (assessments.some(other=>other.code==='SUPPORTED' && other.claim.topicKey===claim.topicKey &&
      other.claim.content!==claim.content)) return {code:'CONFLICT',classification:'conflicting-candidate'}
    if (voted.has(claim.topicKey)) return {code:'DUPLICATE_EVENT',classification}
    voted.add(claim.topicKey)
    if (claim.topicKey.startsWith('method.') && classification==='behavioral-inference')
      return observeMethod(state,job,ledger,support,now)
    const match = resolveConflict(state, support)
    if (match.action === 'conflict') {
      // A fully supported statement which conflicts with one known prior is
      // reviewable. Unsupported/sensitive suggestions never reach this branch.
      const prior=state.records.filter(r=>sameTopic(r,claim))
      if(prior.length===1 && !sameClaim(prior[0],claim) && classification!=='behavioral-inference'){
        ledger.observe(state,support,ledger.evidence(source,task.taskId,support),now)
      }
      return { code: 'CONFLICT', classification: 'conflicting-candidate' }
    }
    if (match.action === 'duplicate') return { code: 'DUPLICATE', classification, memoryId: match.record.id }
    const event = ledger.evidence(source, task.taskId, support)
    const inferred = classification === 'behavioral-inference'
    let evidence = [event]
    let groups = 1
    if (inferred) {
      const observation = ledger.observe(state, support, event, now)
      groups = observation.groups
      if (groups < 2) return { code: observation.repeated ? 'SAME_SCENE' : 'PENDING', groups, classification }
      evidence = observation.evidence
    }
    const fields = { ...claim, evidence, updatedAt: now }
    let record: MemoryRecord
    if (match.action === 'update') {
      record = match.record
      if (record.evidence.some(e => Date.parse(e.occurredAt) > source.receivedAt)) return { code: 'STALE' }
      Object.assign(record, fields)
      record.kind = 'explicit'
      record.revision++
      state.generation++
    } else {
      record = { ...fields, id: crypto.randomUUID(), revision: 1, createdAt: now, status: 'active',
        kind: inferred ? 'observation' : 'explicit' }
      state.records.push(record)
      if (support.correction) state.generation++
    }
    state.candidates = state.candidates.filter(c => !sameTopic(c, claim))
    return { code: match.action === 'update' ? 'UPDATED' : 'CREATED', classification, groups,
      memoryId: record.id, revision: record.revision }
  })
}

// A different method in one task is weak evidence. Preserve the original and
// suspend it only on direct corrective feedback. Two new, independent scenes
// can replace it. Explicitly edited records always win.
function observeMethod(state:MemoryState,job:DecisionTask,ledger:EvidenceLedger,
  support:Extract<Assessment,{code:'SUPPORTED'}>,now:string):MemoryDecision {
  const {classification,claim}=support
  const {source}=job.input
  const prior=state.records.find(r=>sameTopic(r,claim))
  if (!support.scene || prior?.kind==='explicit') return {code:'CONFLICT',classification}
  if (prior?.evidence.some(e=>Date.parse(e.occurredAt)>source.receivedAt)) return {code:'STALE'}
  const event=ledger.evidence(source,job.task.taskId,support)
  if (prior?.status==='active' && sameClaim(prior,claim)) {
    if (prior.evidence.length>=MAX_EVIDENCE_PER_CANDIDATE ||
        prior.evidence.some(e=>e.independenceGroup===event.independenceGroup)) return {code:'SAME_SCENE',classification}
    prior.evidence.push(event)
    prior.revision++
    prior.updatedAt=now
    return {code:'UPDATED',classification,memoryId:prior.id,groups:independentEvidenceCount(prior)}
  }
  if (support.correction) state.candidates=state.candidates.filter(c=>!sameTopic(c,claim)||sameClaim(c,claim))
  const {groups,evidence,repeated}=ledger.observe(state,support,event,now)
  if (groups<2) {
    if (prior?.status==='active' && support.correction) {
      prior.status='conflicted'
      prior.updatedAt=now
      prior.revision++
      state.generation++
      return {code:'UPDATED',classification,memoryId:prior.id,revision:prior.revision,groups}
    }
    return {code:repeated?'SAME_SCENE':'PENDING',classification,groups}
  }
  const record:MemoryRecord={...claim,evidence,createdAt:prior?.createdAt??now,updatedAt:now,
    id:prior?.id??crypto.randomUUID(),revision:(prior?.revision??0)+1,status:'active',kind:'observation'}
  if (prior) {
    Object.assign(prior,record)
    state.generation++
  } else state.records.push(record)
  state.candidates=state.candidates.filter(c=>!sameTopic(c,claim))
  return {code:prior?'UPDATED':'CREATED',classification,groups,memoryId:record.id,revision:record.revision}
}

import type {
  CandidateResult, CandidateView, DeleteResult, EvidenceOrigin, ExplicitResult, ExtractionTicket,
  MemoryInput, MemoryRecord, MemoryState, UpdateResult, UserProfile,
} from './model.js'
import type { MemoryRepository } from './repository.js'
import {
  addEvidence, candidateStatus, evidenceFromOrigin, independentEvidenceCount, manualEvidence,
  sameClaim, sameTopic, validateId, validateInput, validateRevision,
} from './evidence-engine.js'
import { decide, type DecisionTask, type MemoryDecision } from './decision-engine.js'
import { canonical } from './evidence-evaluator.js'
import { EvidenceLedger } from './evidence-ledger.js'
import { buildProfile } from './profile-builder.js'
import { ReviewGuard, parseChange, validateEdit, type ChangeResult } from './management.js'

/** Preserve conflicting observations for review without presenting them as active profile facts. */
function markConflictingObservations(records: MemoryRecord[], explicit: MemoryRecord, now: string): void {
  for (const record of records) {
    if (record.id !== explicit.id && record.kind === 'observation' && record.status === 'active'
      && sameTopic(record, explicit) && !sameClaim(record, explicit)) {
      record.status = 'conflicted'
      record.updatedAt = now
      record.revision++
    }
  }
}

/** The only business entry point that changes repository state. */
export class MemoryService {
  private readonly review=new ReviewGuard()
  constructor(private readonly repository: MemoryRepository, private readonly ledger = new EvidenceLedger(),
    private readonly clock: () => number = Date.now) {}

  async decideCandidates(job: DecisionTask): Promise<MemoryDecision[]> {
    if (!job.candidates.length) return []
    try {
      return await this.repository.transact(state => decide(state, job, this.ledger, this.clock()))
    } catch (error) {
      // Never announce success or cache evidence from a draft which did not commit.
      const code = error instanceof Error && error.message === 'DUPLICATE_EVENT' ? 'DUPLICATE_EVENT' : 'COMMIT_FAILED'
      return job.candidates.map(() => ({ code }))
    }
  }

  /** Hold back a disputed self-report while its opposing statement awaits
   * review. Neither the candidate text nor a stale vote is prompt material. */
  async listMemories(options:{forReference?:boolean}={}): Promise<MemoryRecord[]> {
    const state=await this.repository.read()
    if(!options.forReference)return state.records
    this.ledger.prune(state,this.clock())
    const disputes=state.candidates.filter(c=>c.origin==='automatic' && c.topicKey.startsWith('report.'))
    return state.records.filter(r=>!disputes.some(c=>sameTopic(r,c) && !sameClaim(r,c)))
  }

  async listCandidates(): Promise<CandidateView[]> {
    const state = await this.repository.read()
    this.ledger.prune(state, this.clock())
    return state.candidates.map(candidate => ({ ...candidate, status: candidateStatus(state, candidate) }))
  }

  async getProfile(): Promise<UserProfile> {
    return buildProfile((await this.repository.read()).records)
  }

  async createExtractionTicket(): Promise<ExtractionTicket> {
    const { storeId, generation } = await this.repository.read()
    return { storeId, generation }
  }

  /** A direct user request needs neither an automatic-memory switch nor a model. */
  async rememberExplicit(input: MemoryInput, origin?: { eventId: string; sessionId: string; occurredAt: string }): Promise<ExplicitResult> {
    const valid = validateInput(input)
    const source = origin && {
      eventId: validateId(origin.eventId), sessionId: validateId(origin.sessionId),
      occurredAt: new Date(origin.occurredAt).toISOString(),
    }
    return this.repository.transact(state => {
      // Manual topics can be opaque hashes. An exact known equivalent must not duplicate
      // an automatically accepted claim. Leave other manual wording and topics untouched.
      const known = valid.topicKey.startsWith('manual:') && canonical(valid.content)
      const existing = state.records.find(record => {
        if (sameClaim(record, valid)) return true
        const other = known && canonical(record.content)
        return known && other && record.status === 'active' && sameClaim(known, other)
      })
      if (existing?.kind === 'explicit') return { status: 'duplicate', memory: existing }

      const now = new Date().toISOString()
      state.generation++
      // A deliberate user action makes earlier work on that topic obsolete.
      state.candidates = state.candidates.filter(candidate => !sameTopic(candidate, valid))
      if (existing) {
        existing.kind = 'explicit'
        existing.status = 'active'
        existing.evidence.push({ ...manualEvidence(now), ...source })
        existing.updatedAt = now
        existing.revision++
        markConflictingObservations(state.records, existing, now)
        return { status: 'upgraded', memory: existing }
      }
      const memory: MemoryRecord = {
        id: crypto.randomUUID(), ...valid, kind: 'explicit', status: 'active', evidence: [{ ...manualEvidence(now), ...source }],
        createdAt: now, updatedAt: now, revision: 1,
      }
      state.records.push(memory)
      markConflictingObservations(state.records, memory, now)
      return { status: 'created', memory }
    })
  }

  /**
   * Candidate text is untrusted. Origin and sensitivity/independence assessments
   * must be supplied independently by a trusted input adapter and local checks.
   */
  async submitCandidate(ticket: ExtractionTicket, input: MemoryInput, origin: EvidenceOrigin, signal?: AbortSignal): Promise<CandidateResult> {
    const valid = validateInput(input)
    if (!ticket || typeof ticket.storeId !== 'string' || !Number.isSafeInteger(ticket.generation) || ticket.generation < 0) {
      throw new TypeError('invalid extraction ticket')
    }
    if (!origin || !['user', 'assistant', 'tool'].includes(origin.role)) throw new TypeError('invalid evidence role')
    if (origin.role !== 'user') return { status: 'rejected', reason: 'non-user-source' }
    if (origin.inputKind !== 'direct-user') return { status: 'rejected', reason: 'untrusted-origin' }
    if (origin.sensitivity !== 'non-sensitive') return { status: 'rejected', reason: 'sensitive-or-unknown' }
    if (origin.supportAssessment !== 'supported') return { status: 'rejected', reason: 'unsupported-or-unknown' }
    const evidence = evidenceFromOrigin(origin)

    return this.repository.transact(state => {
      // The check runs inside the serial transaction, not merely before enqueue.
      if (signal?.aborted) return { status: 'cancelled' }
      if (state.storeId !== ticket.storeId || state.generation !== ticket.generation) return { status: 'stale-ticket' }
      const existing = state.records.find(record => sameClaim(record, valid))
      if (existing) return { status: 'duplicate', memory: existing }

      const now = new Date().toISOString()
      let candidate = state.candidates.find(item => !item.origin && sameTopic(item, valid) && sameClaim(item, valid))
      if (!candidate) {
        candidate = { id: crypto.randomUUID(), ...valid, evidence: [], createdAt: now, updatedAt: now }
        state.candidates.push(candidate)
      }
      const added = addEvidence(candidate, evidence)
      if (added === 'limit') return { status: 'rejected', reason: 'evidence-limit' }
      if (added === 'added') candidate.updatedAt = now

      const status = candidateStatus(state, candidate)
      if (status === 'conflict' || independentEvidenceCount(candidate) < 2) {
        return { status, candidate: { ...candidate, status } }
      }
      const memory: MemoryRecord = {
        id: crypto.randomUUID(), content: candidate.content, category: candidate.category,
        topicKey: candidate.topicKey, kind: 'observation', status: 'active', evidence: candidate.evidence,
        createdAt: now, updatedAt: now, revision: 1,
      }
      state.records.push(memory)
      state.candidates = state.candidates.filter(item => item.id !== candidate.id)
      return { status: 'created', memory }
    })
  }

  /** Editing a specific record is an explicit correction, guarded by its revision. */
  async correctMemory(id:string, expectedRevision:number, content:string):Promise<UpdateResult> {
    const key=validateId(id)
    validateRevision(expectedRevision)
    return this.repository.transact(state=>correctRecord(state,key,expectedRevision,content))
  }

  async deleteMemory(id:string, expectedRevision:number):Promise<DeleteResult> {
    const key=validateId(id)
    validateRevision(expectedRevision)
    return this.repository.transact(state=>removeRecord(state,key,expectedRevision))
  }
  async clearMemories():Promise<void> {
    await this.repository.transact(clearState)
  }

  async overview() {
    const state=await this.repository.read()
    this.ledger.prune(state,this.clock())
    return this.review.snapshot(state)
  }

  async changeMemory(value:unknown,current:()=>boolean=()=>true):Promise<ChangeResult> {
    const request=parseChange(value)
    if(!request)return 'INVALID'
    const result=await this.repository.transact((state):ChangeResult=>{
      // A clear confirmation also covers new pending observations. Check it
      // against the live state in the write transaction, not in the RPC handler.
      const live={...state,candidates:state.candidates.map(c=>({...c}))}
      this.ledger.prune(live,this.clock())
      if(!current()||!this.review.current(live,request.token))return 'STALE'
      if(request.action==='clear'){
        clearState(state)
        return 'OK'
      }
      if(request.action==='category'){
        if(![...live.records,...live.candidates].some(row=>row.category===request.category))return 'STALE'
        state.records=state.records.filter(row=>row.category!==request.category)
        state.candidates=state.candidates.filter(row=>row.category!==request.category)
        state.generation++
        return 'OK'
      }
      if(request.action==='approve'){
        const candidate=live.candidates.find(c=>c.id===request.id)
        if(!candidate)return 'STALE'
        const invalid=validateEdit(candidate,request.content)
        if(invalid)return invalid
        const same=state.records.filter(r=>sameTopic(r,candidate))
        // The review page shows the exact prior value, covered by the snapshot token.
        if(same.length>1)return 'CONFLICT'
        const prior=same[0]
        if(prior)return correctRecord(state,prior.id,prior.revision,request.content).status==='updated'?'OK':'CONFLICT'
        const now=new Date().toISOString()
        const record:MemoryRecord={...validateInput({...candidate,content:request.content}),id:crypto.randomUUID(),
          kind:'explicit',status:'active',evidence:[manualEvidence(now,true)],createdAt:now,updatedAt:now,revision:1}
        state.records.push(record)
        invalidateTopic(state,record)
        return 'OK'
      }
      if(request.action==='discard'){
        const candidate=live.candidates.find(c=>c.id===request.id)
        if(!candidate)return 'STALE'
        state.candidates=state.candidates.filter(c=>c.id!==candidate.id)
        state.generation++
        return 'OK'
      }
      const record=state.records.find(r=>r.id===request.id)
      if(!record || record.revision!==request.revision)return 'STALE'
      if(request.action==='delete'){
        return removeRecord(state,record.id,record.revision).status==='deleted'?'OK':'STALE'
      }
      const invalid=validateEdit(record,request.content)
      if(invalid)return invalid
      if(state.records.some(r=>r.id!==record.id && r.status==='active' &&
        r.kind==='explicit' && sameTopic(r,record)))return 'CONFLICT'
      const edited=correctRecord(state,record.id,record.revision,request.content)
      switch(edited.status){
        case 'updated':return 'OK'
        case 'duplicate':return 'DUPLICATE'
        case 'unchanged':return 'UNCHANGED'
        default:return 'STALE'
      }
    })
    if(result==='OK')this.review.invalidate()
    return result
  }
}

function invalidateTopic(state:MemoryState,record:MemoryRecord) {
  // Retire earlier tickets globally. Keep already-committed evidence for other
  // topics, including other preferences in the same category.
  state.generation++
  state.candidates=state.candidates.filter(c=>!sameTopic(c,record))
}
function correctRecord(state:MemoryState,id:string,revision:number,content:string):UpdateResult {
  const memory=state.records.find(item=>item.id===id)
  if(!memory)return {status:'not-found'}
  if(memory.revision!==revision)return {status:'revision-conflict'}
  const input=validateInput({content,category:memory.category,topicKey:memory.topicKey})
  if(state.records.some(item=>item.id!==id && sameClaim(item,input)))return {status:'duplicate'}
  if(memory.content===input.content && memory.kind==='explicit' && memory.status==='active')
    return {status:'unchanged',memory}
  const now=new Date().toISOString()
  memory.content=input.content
  memory.kind='explicit'
  memory.status='active'
  memory.evidence=[manualEvidence(now,true)]
  memory.updatedAt=now
  memory.revision++
  markConflictingObservations(state.records,memory,now)
  invalidateTopic(state,memory)
  return {status:'updated',memory}
}
function removeRecord(state:MemoryState,id:string,revision:number):DeleteResult {
  const index=state.records.findIndex(item=>item.id===id)
  if(index<0)return {status:'not-found'}
  if(state.records[index].revision!==revision)return {status:'revision-conflict'}
  const [record]=state.records.splice(index,1)
  invalidateTopic(state,record)
  return {status:'deleted'}
}
function clearState(state:MemoryState) {
  state.records=[]
  state.candidates=[]
  state.generation++
  state.storeId=crypto.randomUUID()
}

import { z } from 'zod'
import type { MemoryCandidate, MemoryCategory, MemoryRecord, MemoryState } from './model.js'
import { MEMORY_CATEGORIES } from './model.js'
import { candidateStatus, independentEvidenceCount, MAX_CONTENT_LENGTH, sameTopic } from './evidence-engine.js'
import { sensitive } from './evidence-evaluator.js'
import { validRule } from './clauses.js'

export interface MemoryRow {
  id:string
  revision?:number
  category:MemoryCategory
  content:string
  updatedAt:string
  status:'active'|'pending'|'conflicted'
  source:'manual'|'corrected'|'declared'|'inferred'
  scenes:{label:string; date:string}[]
  groups:number
  conflict?:boolean
  automatic?:boolean
  rule?:boolean
  related?:number
  prior?:string
}
export interface MemoryOverview {token:string; items:MemoryRow[]}
export type ChangeResult='OK'|'STALE'|'INVALID'|'SENSITIVE'|'RULE'|'DUPLICATE'|'CONFLICT'|'UNCHANGED'

const id=z.uuid(), revision=z.number().int().positive()
const change=z.discriminatedUnion('action',[
  z.strictObject({token:id,action:z.literal('correct'),id,revision,content:z.string().trim().min(1).max(MAX_CONTENT_LENGTH)}),
  z.strictObject({token:id,action:z.literal('delete'),id,revision}),
  z.strictObject({token:id,action:z.literal('discard'),id}),
  z.strictObject({token:id,action:z.literal('approve'),id,content:z.string().trim().min(1).max(MAX_CONTENT_LENGTH)}),
  z.strictObject({token:id,action:z.literal('category'),category:z.enum(MEMORY_CATEGORIES),confirmed:z.literal(true)}),
  z.strictObject({token:id,action:z.literal('clear'),confirmed:z.literal(true)}),
])
export function parseChange(value:unknown) {
  const parsed=change.safeParse(value)
  return parsed.success?parsed.data:undefined
}
export function validateEdit(row:MemoryRecord|MemoryCandidate,content:string):ChangeResult|undefined {
  if(sensitive(content))return 'SENSITIVE'
  if(/[\u0000-\u001f\u007f]/u.test(content))return 'INVALID'
  // An edit must not turn a bounded rule into an unrestricted priority prompt.
  if(row.topicKey.startsWith('rule.') && !validRule(content))return 'RULE'
}

const labels=new Map(Object.entries({
  math:'数学',english:'英语',language:'语言学习',physics:'物理',cooking:'烹饪',code:'编程',
  photo:'摄影',computer:'电脑',gear:'户外装备',transport:'出行',travel:'旅行',
  sport:'运动',art:'绘画',reading:'阅读',
}))

// Only send displayable evidence. Never serialize raw provenance, untrusted
// reason strings, topic hashes, event IDs, session IDs or the storage identity.
function describe(item:MemoryRecord|MemoryCandidate):MemoryRow {
  const scenes=new Map<string,MemoryRow['scenes'][number]>()
  for(const e of item.evidence){
    const group=e.independenceGroup
    if(!e.independenceConfirmed || !group || scenes.has(group))continue
    const label=labels.get(group.split('/').at(-1)!)
    if(label)scenes.set(group,{label,date:e.occurredAt})
  }
  const last=item.evidence.at(-1)
  const pending=!('kind' in item)
  const source=pending || item.kind==='observation'?'inferred':
    last?.source!=='manual-request'?'declared':last.reason==='用户明确更正记忆'?'corrected':'manual'
  return {
    id:item.id,category:item.category,content:item.content,updatedAt:item.updatedAt,source,
    scenes:[...scenes.values()],groups:independentEvidenceCount(item),
    ...(pending?{status:'pending',automatic:item.origin==='automatic'}:
      {status:item.status,revision:item.revision,rule:item.topicKey.startsWith('rule.')}),
  }
}

// Record revisions cover edits and evidence changes. Candidates have no revision,
// so include their exact evidence membership. No second copy of user text is kept.
function versionOf(state:MemoryState) {
  return JSON.stringify([state.storeId,state.generation,
    state.records.map(r=>[r.id,r.revision,r.status]),
    state.candidates.map(c=>[c.id,c.updatedAt,c.evidence.map(e=>[e.eventId,e.occurredAt])])])
}
export class ReviewGuard {
  private last?:{token:string;version:string}
  snapshot(state:MemoryState):MemoryOverview {
    const version=versionOf(state)
    if(this.last?.version!==version)this.last={token:crypto.randomUUID(),version}
    const items:MemoryRow[]=state.records.map(row=>({...describe(row),related:state.candidates.filter(c=>sameTopic(c,row)).length}))
    for(const candidate of state.candidates){
      items.push({...describe(candidate),conflict:candidateStatus(state,candidate)==='conflict',
        prior:state.records.find(r=>sameTopic(r,candidate))?.content,
        related:state.candidates.filter(c=>c.id!==candidate.id && sameTopic(c,candidate)).length})
    }
    return {token:this.last.token,items}
  }
  current(state:MemoryState,token:string){
    return this.last?.token===token && this.last.version===versionOf(state)
  }
  invalidate(){this.last=undefined}
}

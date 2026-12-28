import type { MemoryState } from './model.js'
import { canonical, type Support } from './evidence-evaluator.js'
import { sameClaim, sameTopic } from './evidence-engine.js'

/** Older manual entries may have opaque topic keys. Only exact, known meanings can be reconciled. */
export function resolveConflict(state: MemoryState, support: Support) {
  const claim = support.claim
  if (claim.topicKey.startsWith('rule.')) {
    const record=state.records.find(r=>r.topicKey===claim.topicKey)
    if (!record) return {action:'create'} as const
    if (record.status!=='active') return {action:'conflict'} as const
    return sameClaim(record,claim) ? {action:'duplicate',record} as const : {action:'update',record} as const
  }
  if (claim.topicKey.startsWith('report.')) {
    const existing=state.records.find(r=>r.topicKey===claim.topicKey)
    if (!existing) return {action:'create'} as const
    return existing.status==='active' && sameClaim(existing,claim)
      ? {action:'duplicate',record:existing} as const : {action:'conflict'} as const
  }
  const matches = state.records.filter(r => sameTopic(r, claim) || canonical(r.content)?.topicKey === claim.topicKey)
  if (matches.length > 1 || matches[0]?.status === 'conflicted') return { action: 'conflict' } as const
  const record = matches[0]
  if (!record) {
    if (state.candidates.some(c => sameTopic(c, claim) && !sameClaim(c, claim)) && !support.correction)
      return { action: 'conflict' } as const
    return { action: 'create' } as const
  }
  const existing = canonical(record.content)
  if (!existing || existing.topicKey !== claim.topicKey) return { action: 'conflict' } as const
  const same = sameClaim(existing, claim)
  if (same && (record.kind === 'explicit' || support.classification === 'behavioral-inference'))
    return { action: 'duplicate', record } as const
  if (support.correction || (same && record.kind === 'observation')) return { action: 'update', record } as const
  return { action: 'conflict' } as const
}

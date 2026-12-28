import type { MemoryEvidence, MemoryState } from './model.js'
import type { InputSource } from './task-evidence.js'
import type { Support } from './evidence-evaluator.js'
import { independentEvidenceCount, sameClaim } from './evidence-engine.js'

/** Pending evidence lives only in the repository draft, so rollback also rolls back group counts.
 * Active records keep the bounded provenance that justified promotion until edited/deleted. */
export class EvidenceLedger {
  constructor(readonly ttlMs = 30 * 86_400_000, readonly capacity = 128) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || !Number.isSafeInteger(capacity) || capacity < 1)
      throw new RangeError('invalid ledger bounds')
  }

  prune(state: MemoryState, now: number): void {
    state.candidates = state.candidates.filter(item => {
      if (item.origin !== 'automatic') return true
      item.evidence = item.evidence.filter(e => {
        const age = now - Date.parse(e.occurredAt)
        return age >= 0 && age < this.ttlMs
      })
      return item.evidence.length > 0
    })
  }

  seen(state: MemoryState, source: InputSource, taskId: string): boolean {
    return [...state.records, ...state.candidates].some(item => item.evidence.some(e =>
      e.taskId === taskId || e.eventId === source.messageId ||
      (e.sessionId === source.sessionId && e.sourceRpcId === source.sourceRpcId)))
  }

  evidence(source: InputSource, taskId: string, support: Support): MemoryEvidence {
    const inferred = support.classification === 'behavioral-inference'
    return {
      source: 'user-input', sessionId: source.sessionId, eventId: source.messageId,
      sourceRpcId: source.sourceRpcId, taskId, occurredAt: new Date(source.receivedAt).toISOString(),
      reason: inferred ? (support.correction ? '用户纠正了任务做法' : '用户在当前任务中要求该做法')
        : support.correction ? '用户明确更正' : '用户直接陈述稳定事实或偏好',
      ...(inferred ? { independenceGroup: support.claim.topicKey + '/' + (support.scene ?? 'unknown'),
        independenceConfirmed: !!support.scene } : {}),
    }
  }

  observe(state: MemoryState, support: Support, evidence: MemoryEvidence, now: string) {
    let pending = state.candidates.find(c => c.origin === 'automatic' && sameClaim(c, support.claim))
    if (!pending) {
      pending = { origin: 'automatic', id: crypto.randomUUID(), ...support.claim, evidence: [], createdAt: now, updatedAt: now }
      state.candidates.push(pending)
    }
    // One representative per scene. Rephrasing cannot refresh an expiring observation.
    const repeated = pending.evidence.some(e => e.independenceGroup === evidence.independenceGroup)
    if (!repeated) {
      pending.evidence.push(evidence)
      pending.updatedAt = now
      const all = state.candidates.filter(c => c.origin === 'automatic').flatMap(c => c.evidence)
      if (all.length > this.capacity) {
        const oldest = all.reduce((a, b) => a.occurredAt <= b.occurredAt ? a : b)
        for (const c of state.candidates) if (c.origin === 'automatic') c.evidence = c.evidence.filter(e => e !== oldest)
        state.candidates = state.candidates.filter(c => c.origin !== 'automatic' || c.evidence.length)
      }
    }
    return { repeated, groups: independentEvidenceCount(pending), evidence: pending.evidence.filter(e => e.independenceConfirmed) }
  }
}

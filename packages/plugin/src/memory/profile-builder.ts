import { MEMORY_CATEGORIES } from './model.js'
import type { MemoryRecord, UserProfile } from './model.js'
import { independentEvidenceCount } from './evidence-engine.js'

/** Build a fresh projection; no candidate or second authoritative profile is stored. */
export function buildProfile(records: readonly MemoryRecord[]): UserProfile {
  const profile = Object.fromEntries(MEMORY_CATEGORIES.map(category => [category, []])) as unknown as UserProfile
  for (const record of records) {
    if (record.status !== 'active') continue
    const scenes=record.kind==='observation' && record.topicKey.startsWith('method.')
      ? independentEvidenceCount(record) : undefined
    profile[record.category].push({ memoryId: record.id, revision: record.revision, content: record.content,
      ...(scenes===undefined?{}:{scenes}) })
  }
  return profile
}

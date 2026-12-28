import type { MemoryRepository } from './repository.js'

export interface ProfileRepository extends MemoryRepository {
  close(): void
}
export function openProfile(context: unknown): ProfileRepository

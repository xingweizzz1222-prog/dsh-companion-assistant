import type { MemoryState } from './model.js'

/**
 * A transaction is synchronous and atomic: it sees the latest state, either
 * commits all changes or none, and cannot retain a mutable repository reference.
 * A future persistent implementation must provide the same guarantees separately.
 */
export interface MemoryRepository {
  read(): Promise<MemoryState>
  transact<T>(change: (draft: MemoryState) => T): Promise<T>
}

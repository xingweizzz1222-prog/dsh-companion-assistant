import type { MemoryState } from './model.js'
import type { MemoryRepository } from './repository.js'

/** An independent, ephemeral repository. It intentionally has no persistence. */
export class InMemoryRepository implements MemoryRepository {
  private state: MemoryState = {
    storeId: crypto.randomUUID(), generation: 0, records: [], candidates: [],
  }
  private tail: Promise<void> = Promise.resolve()

  read(): Promise<MemoryState> {
    return this.tail.then(() => structuredClone(this.state))
  }

  transact<T>(change: (draft: MemoryState) => T): Promise<T> {
    const operation = this.tail.then(() => {
      const draft = structuredClone(this.state)
      const result = change(draft)
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        throw new TypeError('Repository transactions must be synchronous')
      }
      // Copy both sides to prevent a caller from mutating committed state by alias.
      const next = structuredClone(draft)
      const output = structuredClone(result)
      this.state = next
      return output
    })
    this.tail = operation.then(() => undefined, () => undefined)
    return operation
  }
}
